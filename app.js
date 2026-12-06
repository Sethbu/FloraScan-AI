/**
 * FloraScan AI - Frontend Application Controller
 * Connects to Cloudflare Worker -> Pl@ntNet API v2 + GBIF Backbone + Wikipedia REST API.
 * Zero hardcoded plant responses or simulated scans.
 */

const STORAGE_KEYS = {
  HISTORY: "florascan_history_v1",
  WORKER_URL: "florascan_worker_url_v1",
};

// Default Cloudflare Worker endpoint (users can override in About & API tab)
const DEFAULT_WORKER_URL = "https://florascan-ai-proxy.sethmugar.workers.dev";
const PREVIOUS_WORKER_URL = "https://florascan-ai.sethmugar.workers.dev";

const state = {
  selectedBlob: null,
  previewDataUrl: null,
  cameraStream: null,
  facingMode: "environment", // Prefer rear camera on mobile
  currentScanRecord: null,
  activeMatchIndex: 0,
  history: [],
  workerUrl: "",
};

// ==================== INITIALIZATION ====================
document.addEventListener("DOMContentLoaded", () => {
  loadPersistedState();
  bindNavigation();
  bindScannerEvents();
  bindConfigEvents();
  renderDashboard();
  renderHistory();
  checkWorkerConfiguration();
});

function loadPersistedState() {
  try {
    const savedHistory = localStorage.getItem(STORAGE_KEYS.HISTORY);
    state.history = savedHistory ? JSON.parse(savedHistory) : [];
  } catch {
    state.history = [];
  }

  const storedWorkerUrl = localStorage.getItem(STORAGE_KEYS.WORKER_URL);
  const savedWorkerUrl =
    !storedWorkerUrl || storedWorkerUrl === PREVIOUS_WORKER_URL
      ? DEFAULT_WORKER_URL
      : storedWorkerUrl;
  state.workerUrl = normalizeWorkerUrl(savedWorkerUrl) || "";
  if (storedWorkerUrl === PREVIOUS_WORKER_URL) {
    localStorage.setItem(STORAGE_KEYS.WORKER_URL, state.workerUrl);
  }
  if (savedWorkerUrl && !state.workerUrl) {
    localStorage.removeItem(STORAGE_KEYS.WORKER_URL);
  }

  const workerInput = document.getElementById("workerUrlInput");
  if (workerInput && state.workerUrl) {
    workerInput.value = state.workerUrl;
  }
}

function checkWorkerConfiguration() {
  const banner = document.getElementById("configBanner");
  if (!state.workerUrl) {
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

// ==================== NAVIGATION ====================
function bindNavigation() {
  document.querySelectorAll("[data-target]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const target = el.getAttribute("data-target");
      if (target) navigateTo(target);
    });
  });
}

function navigateTo(viewName) {
  // Stop camera stream if leaving scanner
  if (viewName !== "scanner" && state.cameraStream) {
    stopCamera();
  }

  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  const targetView = document.getElementById(`view-${viewName}`);
  if (targetView) targetView.classList.add("active");

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.target === viewName);
  });

  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ==================== SCANNER: UPLOAD & CAMERA ====================
function bindScannerEvents() {
  const tabUpload = document.getElementById("tabUpload");
  const tabCamera = document.getElementById("tabCamera");
  const panelUpload = document.getElementById("panelUpload");
  const panelCamera = document.getElementById("panelCamera");
  const fileInput = document.getElementById("fileInput");
  const dropzone = document.getElementById("dropzone");

  tabUpload.addEventListener("click", () => {
    tabUpload.classList.add("active");
    tabCamera.classList.remove("active");
    panelUpload.classList.remove("hidden");
    panelCamera.classList.add("hidden");
    stopCamera();
  });

  tabCamera.addEventListener("click", () => {
    tabCamera.classList.add("active");
    tabUpload.classList.remove("active");
    panelCamera.classList.remove("hidden");
    panelUpload.classList.add("hidden");
  });

  // File input & Drag-and-Drop
  fileInput.addEventListener("change", (e) => {
    if (e.target.files && e.target.files[0]) {
      handleImageFile(e.target.files[0]);
    }
  });

  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("dragover");
  });

  dropzone.addEventListener("dragleave", () => {
    dropzone.classList.remove("dragover");
  });

  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("dragover");
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleImageFile(e.dataTransfer.files[0]);
    }
  });

  // Camera buttons
  document.getElementById("startCameraBtn").addEventListener("click", startCamera);
  document.getElementById("switchCameraBtn").addEventListener("click", switchCamera);
  document.getElementById("capturePhotoBtn").addEventListener("click", capturePhoto);
  document.getElementById("stopCameraBtn").addEventListener("click", stopCamera);

  // Preview & Identify buttons
  document.getElementById("clearImageBtn").addEventListener("click", clearPreview);
  document.getElementById("identifyBtn").addEventListener("click", runPlantIdentification);
}

function handleImageFile(file) {
  hideScannerError();

  const validTypes = ["image/jpeg", "image/png", "image/webp"];
  if (!validTypes.includes(file.type)) {
    showScannerError("Invalid file format. Please upload a JPEG, PNG, or WebP image.");
    return;
  }

  const maxBytes = 10 * 1024 * 1024; // 10 MB
  if (file.size > maxBytes) {
    showScannerError("Image exceeds 10 MB limit. Please select a smaller photograph.");
    return;
  }

  // Resize/compress large images via Canvas so uploads are fast and within API limits
  const reader = new FileReader();
  reader.onload = (event) => {
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth * img.naturalHeight > 40000000) {
        showScannerError("Image dimensions are too large. Please choose a smaller photograph.");
        return;
      }
      const { blob, dataUrl } = resizeImageToJpeg(img, 1280, 0.88);
      setSpecimenPreview(blob, dataUrl);
    };
    img.onerror = () => showScannerError("Could not decode the selected image file.");
    img.src = event.target.result;
  };
  reader.readAsDataURL(file);
}

function resizeImageToJpeg(imgElement, maxDimension, quality) {
  let width = imgElement.width;
  let height = imgElement.height;

  if (width > maxDimension || height > maxDimension) {
    if (width > height) {
      height = Math.round((height * maxDimension) / width);
      width = maxDimension;
    } else {
      width = Math.round((width * maxDimension) / height);
      height = maxDimension;
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(imgElement, 0, 0, width, height);

  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  const byteString = atob(dataUrl.split(",")[1]);
  const ab = new ArrayBuffer(byteString.length);
  const ia = new Uint8Array(ab);
  for (let i = 0; i < byteString.length; i++) {
    ia[i] = byteString.charCodeAt(i);
  }
  const blob = new Blob([ab], { type: "image/jpeg" });

  return { blob, dataUrl };
}

function setSpecimenPreview(blob, dataUrl) {
  state.selectedBlob = blob;
  state.previewDataUrl = dataUrl;

  const previewImg = document.getElementById("previewImage");
  const previewEmpty = document.getElementById("previewEmpty");

  previewImg.src = dataUrl;
  previewImg.classList.remove("hidden");
  previewEmpty.classList.add("hidden");

  document.getElementById("clearImageBtn").disabled = false;
  document.getElementById("identifyBtn").disabled = false;
}

function clearPreview() {
  state.selectedBlob = null;
  state.previewDataUrl = null;
  document.getElementById("fileInput").value = "";

  const previewImg = document.getElementById("previewImage");
  previewImg.src = "";
  previewImg.classList.add("hidden");
  document.getElementById("previewEmpty").classList.remove("hidden");

  document.getElementById("clearImageBtn").disabled = true;
  document.getElementById("identifyBtn").disabled = true;
  hideScannerError();
}

// ==================== MEDIADEVICES CAMERA ENGINE ====================
async function startCamera() {
  const errEl = document.getElementById("cameraErrorMsg");
  errEl.classList.add("hidden");

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    errEl.textContent = "Camera API is not supported in this browser or requires HTTPS.";
    errEl.classList.remove("hidden");
    return;
  }

  stopCamera();

  try {
    const constraints = {
      video: {
        facingMode: { ideal: state.facingMode },
        width: { ideal: 1280 },
        height: { ideal: 960 },
      },
      audio: false,
    };

    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    state.cameraStream = stream;

    const video = document.getElementById("cameraVideo");
    video.srcObject = stream;

    document.getElementById("cameraPlaceholder").classList.add("hidden");
    document.getElementById("capturePhotoBtn").disabled = false;
    document.getElementById("stopCameraBtn").disabled = false;

    // Enable switch camera if multiple video inputs exist
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter((d) => d.kind === "videoinput");
    document.getElementById("switchCameraBtn").disabled = videoInputs.length < 2;
  } catch (err) {
    let msg = "Unable to access camera.";
    if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
      msg = "Camera permission denied. Please allow camera access in browser settings or use Photo Upload.";
    } else if (err.name === "NotFoundError") {
      msg = "No camera hardware detected on this device. Please use Photo Upload.";
    }
    errEl.textContent = msg;
    errEl.classList.remove("hidden");
  }
}

async function switchCamera() {
  state.facingMode = state.facingMode === "environment" ? "user" : "environment";
  await startCamera();
}

function capturePhoto() {
  const video = document.getElementById("cameraVideo");
  const canvas = document.getElementById("cameraCanvas");

  if (!video.videoWidth) return;

  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
  canvas.toBlob(
    (blob) => {
      if (blob) {
        setSpecimenPreview(blob, dataUrl);
        hideScannerError();
      }
    },
    "image/jpeg",
    0.9
  );
}

function stopCamera() {
  if (state.cameraStream) {
    state.cameraStream.getTracks().forEach((track) => track.stop());
    state.cameraStream = null;
  }
  const video = document.getElementById("cameraVideo");
  if (video) video.srcObject = null;

  document.getElementById("cameraPlaceholder").classList.remove("hidden");
  document.getElementById("capturePhotoBtn").disabled = true;
  document.getElementById("switchCameraBtn").disabled = true;
  document.getElementById("stopCameraBtn").disabled = true;
}

// ==================== AI IDENTIFICATION PIPELINE ====================
async function runPlantIdentification() {
  hideScannerError();

  if (!state.selectedBlob) {
    showScannerError("Please upload or capture a plant image first.");
    return;
  }

  if (!state.workerUrl) {
    showScannerError(
      "Cloudflare Worker Proxy URL is not configured. Open 'About & API' to set your free proxy endpoint."
    );
    return;
  }

  const loadingBox = document.getElementById("loadingState");
  const loadingStepText = document.getElementById("loadingStepText");
  const identifyBtn = document.getElementById("identifyBtn");

  identifyBtn.disabled = true;
  loadingBox.classList.remove("hidden");
  loadingStepText.textContent = "Step 1/2: Analyzing plant morphology via Pl@ntNet AI...";

  try {
    const organ = document.getElementById("organSelect").value;
    const formData = new FormData();
    formData.append("images", state.selectedBlob, "specimen.jpg");
    formData.append("organs", organ);

    const endpoint = `${state.workerUrl.replace(/\/+$/, "")}/api/identify`;
    const response = await fetch(endpoint, {
      method: "POST",
      body: formData,
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || `Identification failed (HTTP ${response.status})`);
    }

    if (!data.results || data.results.length === 0) {
      throw new Error(
        "No matching plant species found. Ensure the photograph clearly shows leaves, flowers, or fruits."
      );
    }

    // Take top 3 matches from Pl@ntNet
    const top3Raw = data.results.slice(0, 3);

    loadingStepText.textContent =
      "Step 2/2: Fetching verified taxonomy & botanical data from GBIF & Wikipedia...";

    // Enrich each of the top 3 matches using free keyless botanical APIs
    const enrichedMatches = await Promise.all(
      top3Raw.map((item) => enrichBotanicalCandidate(item, organ))
    );

    // Create thumbnail for LocalStorage persistence
    const thumbUrl = await createThumbnailDataUrl(state.previewDataUrl, 360);

    const scanRecord = {
      id: `scan_${Date.now()}`,
      timestamp: new Date().toISOString(),
      organSelected: organ,
      imageThumb: thumbUrl,
      matches: enrichedMatches,
    };

    state.currentScanRecord = scanRecord;
    state.activeMatchIndex = 0;

    saveScanToHistory(scanRecord);
    renderResultsView(scanRecord, 0);
    navigateTo("results");
  } catch (err) {
    showScannerError(err.message || "An unexpected error occurred during identification.");
  } finally {
    loadingBox.classList.add("hidden");
    identifyBtn.disabled = false;
  }
}

/**
 * Enriches a Pl@ntNet match with GBIF Backbone Taxonomy and Wikipedia Botanical Summary.
 * Never fabricates missing fields; marks unavailable fields explicitly as "Not available".
 */
async function enrichBotanicalCandidate(plantNetItem, organ) {
  const speciesObj = plantNetItem.species || {};
  const scientificName =
    speciesObj.scientificNameWithoutAuthor ||
    speciesObj.scientificName ||
    "Not available";
  const authorship = speciesObj.scientificNameAuthorship || "";
  const commonNames = Array.isArray(speciesObj.commonNames)
    ? speciesObj.commonNames
    : [];
  const primaryCommonName =
    commonNames.length > 0 ? commonNames[0] : "Common name not available";

  const familyName = speciesObj.family?.scientificNameWithoutAuthor || "Not available";
  const genusName = speciesObj.genus?.scientificNameWithoutAuthor || "Not available";
  const confidencePercent = Math.round((plantNetItem.score || 0) * 1000) / 10;

  // Query GBIF Species Match API (free, keyless)
  let gbifData = null;
  try {
    const gbifRes = await fetch(
      `https://api.gbif.org/v1/species/match?name=${encodeURIComponent(
        scientificName
      )}&kingdom=Plantae`
    );
    if (gbifRes.ok) {
      gbifData = await gbifRes.json();
    }
  } catch {
    gbifData = null;
  }

  // Query Wikipedia REST Summary API (free, keyless)
  let wikiSummary = null;
  try {
    const wikiTitle = scientificName.replace(/\s+/g, "_");
    const wikiRes = await fetch(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(wikiTitle)}`
    );
    if (wikiRes.ok) {
      wikiSummary = await wikiRes.json();
    }
  } catch {
    wikiSummary = null;
  }

  // Query GBIF Species Distributions endpoint if usageKey is available
  let distributionText = "Not available";
  if (gbifData && gbifData.usageKey) {
    try {
      const distRes = await fetch(
        `https://api.gbif.org/v1/species/${gbifData.usageKey}/distributions?limit=8`
      );
      if (distRes.ok) {
        const distJson = await distRes.json();
        const localities = (distJson.results || [])
          .map((d) => d.locality || d.country)
          .filter(Boolean);
        const uniqueLocalities = [...new Set(localities)];
        if (uniqueLocalities.length > 0) {
          distributionText = uniqueLocalities.slice(0, 6).join(", ");
        }
      }
    } catch {
      distributionText = "Not available";
    }
  }

  const description =
    wikiSummary && wikiSummary.extract
      ? wikiSummary.extract
      : "Not available in public botanical summary records.";

  const characteristics =
    wikiSummary && wikiSummary.description
      ? `Botanical classification: ${wikiSummary.description}. Evaluated primarily via ${organ === "auto" ? "visible plant structures" : organ} morphology.`
      : `Evaluated via ${organ === "auto" ? "visible plant structures" : organ} morphology. Additional morphological traits: Not available.`;

  const habitat =
    gbifData && gbifData.habitat
      ? gbifData.habitat
      : "Not available";

  const facts =
    commonNames.length > 1
      ? `Also known as: ${commonNames.slice(1, 5).join(", ")}. Taxonomic status in GBIF: ${
          gbifData?.status || "Not available"
        }.`
      : `Taxonomic status in GBIF: ${gbifData?.status || "Not available"}.`;

  return {
    commonName: primaryCommonName,
    allCommonNames: commonNames,
    scientificName,
    authorship,
    confidence: confidencePercent,
    taxonomy: {
      kingdom: gbifData?.kingdom || "Plantae",
      phylum: gbifData?.phylum || "Not available",
      class: gbifData?.class || "Not available",
      order: gbifData?.order || "Not available",
      family: gbifData?.family || familyName,
      genus: gbifData?.genus || genusName,
      species: gbifData?.species || scientificName,
    },
    description,
    characteristics,
    habitat,
    distribution: distributionText,
    facts,
    gbifUsageKey: gbifData?.usageKey || plantNetItem.gbif?.id || null,
    powoId: plantNetItem.powo?.id || null,
  };
}

// ==================== RESULTS RENDERING ====================
function renderResultsView(record, matchIndex) {
  const match = record.matches[matchIndex];
  if (!match) return;

  document.getElementById("navResultsBtn").disabled = false;
  document.getElementById("resultTimestamp").textContent = `Scanned on ${new Date(
    record.timestamp
  ).toLocaleString()}`;

  // Use full preview if active scan, otherwise saved thumbnail
  const imgSrc =
    state.currentScanRecord &&
    state.currentScanRecord.id === record.id &&
    state.previewDataUrl
      ? state.previewDataUrl
      : safeThumbnailDataUrl(record.imageThumb);
  const resultImage = document.getElementById("resImage");
  if (imgSrc) {
    resultImage.src = imgSrc;
  } else {
    resultImage.removeAttribute("src");
  }

  // Confidence bar & Low Confidence Warning (< 35%)
  const confBanner = document.getElementById("lowConfidenceBanner");
  if (match.confidence < 35) {
    confBanner.classList.remove("hidden");
  } else {
    confBanner.classList.add("hidden");
  }

  document.getElementById("resConfidenceText").textContent = `${match.confidence}%`;
  const bar = document.getElementById("resConfidenceBar");
  bar.style.width = `${Math.min(100, Math.max(2, match.confidence))}%`;
  bar.style.backgroundColor =
    match.confidence >= 60
      ? "var(--forest-600)"
      : match.confidence >= 35
      ? "#d97706"
      : "#dc2626";

  // Taxonomy
  document.getElementById("taxKingdom").textContent = match.taxonomy.kingdom;
  document.getElementById("taxPhylum").textContent = match.taxonomy.phylum;
  document.getElementById("taxClass").textContent = match.taxonomy.class;
  document.getElementById("taxOrder").textContent = match.taxonomy.order;
  document.getElementById("taxFamily").textContent = match.taxonomy.family;
  document.getElementById("taxGenus").textContent = match.taxonomy.genus;
  document.getElementById("taxSpecies").textContent = match.taxonomy.species;

  // Core Identity & Scientific Monograph
  document.getElementById("resFamilyBadge").textContent = `Family: ${match.taxonomy.family}`;
  document.getElementById("resCommonName").textContent = match.commonName;
  document.getElementById("resScientificName").textContent = match.scientificName;
  document.getElementById("resAuthorship").textContent = match.authorship
    ? ` (${match.authorship})`
    : "";

  document.getElementById("resDescription").textContent = match.description;
  document.getElementById("resCharacteristics").textContent = match.characteristics;
  document.getElementById("resHabitat").textContent = match.habitat;
  document.getElementById("resDistribution").textContent = match.distribution;
  document.getElementById("resFacts").textContent = match.facts;

  // Authoritative Database Links
  const refContainer = document.getElementById("resReferences");
  refContainer.innerHTML = "";
  const encodedSci = encodeURIComponent(match.scientificName);

  const links = [
    {
      label: "Plants of the World Online (Kew)",
      url: match.powoId
        ? `https://powo.science.kew.org/taxon/${match.powoId}`
        : `https://powo.science.kew.org/results?q=${encodedSci}`,
    },
    {
      label: "GBIF Biodiversity Record",
      url: match.gbifUsageKey
        ? `https://www.gbif.org/species/${match.gbifUsageKey}`
        : `https://www.gbif.org/species/search?q=${encodedSci}`,
    },
    {
      label: "World Flora Online",
      url: `https://www.worldfloraonline.org/search?query=${encodedSci}`,
    },
    {
      label: "iNaturalist Taxon",
      url: `https://www.inaturalist.org/taxa/search?q=${encodedSci}`,
    },
  ];

  links.forEach((link) => {
    const a = document.createElement("a");
    a.href = link.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.className = "ref-link";
    a.textContent = `${link.label} ↗`;
    refContainer.appendChild(a);
  });

  // Top 3 Matches List
  const matchesList = document.getElementById("topMatchesList");
  matchesList.innerHTML = "";

  record.matches.forEach((candidate, idx) => {
    const item = document.createElement("div");
    item.className = `match-item ${idx === matchIndex ? "active-match" : ""}`;
    const identity = document.createElement("div");
    const commonName = document.createElement("strong");
    commonName.textContent = `#${idx + 1} ${candidate.commonName}`;
    const scientificName = document.createElement("em");
    scientificName.className = "muted";
    scientificName.textContent = candidate.scientificName;
    identity.append(commonName, document.createElement("br"), scientificName);

    const confidence = document.createElement("span");
    confidence.className = "pill";
    confidence.textContent = `${candidate.confidence}% match`;
    const confidenceContainer = document.createElement("div");
    confidenceContainer.appendChild(confidence);
    item.append(identity, confidenceContainer);
    item.addEventListener("click", () => renderResultsView(record, idx));
    matchesList.appendChild(item);
  });
}

// ==================== HISTORY & DASHBOARD PERSISTENCE ====================
function saveScanToHistory(record) {
  state.history.unshift(record);
  // Keep latest 30 scans to stay well within LocalStorage 5MB quota
  if (state.history.length > 30) {
    state.history = state.history.slice(0, 30);
  }
  localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(state.history));
  renderDashboard();
  renderHistory();
}

function deleteHistoryItem(id) {
  state.history = state.history.filter((item) => item.id !== id);
  localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(state.history));
  renderDashboard();
  renderHistory();
}

function renderDashboard() {
  document.getElementById("totalScansCount").textContent = state.history.length;
  document.getElementById("historyBadge").textContent = state.history.length;

  const recentGrid = document.getElementById("recentScansGrid");
  if (state.history.length === 0) {
    recentGrid.innerHTML = `
      <div class="empty-state">
        <p>No plants scanned yet. Click <strong>Start Plant Scan</strong> to analyze your first specimen.</p>
      </div>`;
    return;
  }

  recentGrid.innerHTML = "";
  state.history.slice(0, 3).forEach((record) => {
    recentGrid.appendChild(buildHistoryCard(record, false));
  });
}

function renderHistory() {
  const historyGrid = document.getElementById("historyListGrid");
  if (state.history.length === 0) {
    historyGrid.innerHTML = `
      <div class="empty-state">
        <p>No scan records found in local storage.</p>
      </div>`;
    return;
  }

  historyGrid.innerHTML = "";
  state.history.forEach((record) => {
    historyGrid.appendChild(buildHistoryCard(record, true));
  });
}

function buildHistoryCard(record, allowDelete) {
  const top = record.matches && record.matches[0];
  if (!top) return document.createElement("article");

  const card = document.createElement("article");
  card.className = "history-card";

  const image = document.createElement("img");
  image.alt = String(top.commonName || "Scanned plant");
  image.className = "history-thumb";
  const thumbnail = safeThumbnailDataUrl(record.imageThumb);
  if (thumbnail) image.src = thumbnail;

  const body = document.createElement("div");
  body.className = "history-body";
  const meta = document.createElement("div");
  meta.className = "history-meta";
  meta.textContent = `${new Date(record.timestamp).toLocaleDateString()} • ${top.confidence}% confidence`;
  const title = document.createElement("div");
  title.className = "history-title";
  title.textContent = top.commonName;
  const scientificName = document.createElement("div");
  scientificName.className = "history-sci";
  const scientificNameText = document.createElement("em");
  scientificNameText.textContent = top.scientificName;
  scientificName.appendChild(scientificNameText);

  const actions = document.createElement("div");
  actions.className = "history-actions";
  const viewButton = document.createElement("button");
  viewButton.className = "btn btn-secondary btn-sm view-btn";
  viewButton.textContent = "View Report";
  actions.appendChild(viewButton);
  if (allowDelete) {
    const deleteButton = document.createElement("button");
    deleteButton.className = "btn btn-danger-outline btn-sm del-btn";
    deleteButton.textContent = "Delete";
    actions.appendChild(deleteButton);
  }
  body.append(meta, title, scientificName, actions);
  card.append(image, body);

  card.querySelector(".view-btn").addEventListener("click", () => {
    state.currentScanRecord = record;
    renderResultsView(record, 0);
    navigateTo("results");
  });

  if (allowDelete) {
    card.querySelector(".del-btn").addEventListener("click", () => {
      deleteHistoryItem(record.id);
    });
  }

  return card;
}

// ==================== CONFIGURATION & HELPERS ====================
function bindConfigEvents() {
  document.getElementById("openConfigModalBtn").addEventListener("click", () => {
    navigateTo("about");
  });

  document.getElementById("saveWorkerUrlBtn").addEventListener("click", async () => {
    const input = document.getElementById("workerUrlInput").value.trim();
    const statusText = document.getElementById("workerStatusText");

    if (!input) {
      localStorage.removeItem(STORAGE_KEYS.WORKER_URL);
      state.workerUrl = "";
      checkWorkerConfiguration();
      statusText.textContent = "Endpoint cleared.";
      return;
    }

    const normalizedUrl = normalizeWorkerUrl(input);
    if (!normalizedUrl) {
      statusText.textContent =
        "Enter a valid HTTPS Worker URL without a path, query, or credentials.";
      return;
    }

    state.workerUrl = normalizedUrl;
    document.getElementById("workerUrlInput").value = normalizedUrl;
    localStorage.setItem(STORAGE_KEYS.WORKER_URL, state.workerUrl);
    checkWorkerConfiguration();

    statusText.textContent = "Testing connection to Cloudflare Worker...";
    try {
      const res = await fetch(`${state.workerUrl}/health`);
      const json = await res.json();
      if (res.ok && json.configured) {
        statusText.textContent = "Connected! Cloudflare Worker and Pl@ntNet API key are active.";
      } else if (res.ok && !json.configured) {
        statusText.textContent =
          "Worker reachable, but PLANTNET_API_KEY secret is missing on the Worker.";
      } else {
        statusText.textContent = "Worker responded with an error status.";
      }
    } catch {
      statusText.textContent =
        "Saved URL, but could not reach /health endpoint. Verify the Worker URL.";
    }
  });

  document.getElementById("clearHistoryBtn").addEventListener("click", () => {
    if (confirm("Delete all saved plant scan history from this browser?")) {
      state.history = [];
      localStorage.removeItem(STORAGE_KEYS.HISTORY);
      renderDashboard();
      renderHistory();
    }
  });
}

function createThumbnailDataUrl(dataUrl, maxWidth) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const { dataUrl: thumb } = resizeImageToJpeg(img, maxWidth, 0.72);
      resolve(thumb);
    };
    img.src = dataUrl;
  });
}

function showScannerError(msg) {
  const box = document.getElementById("scannerError");
  box.textContent = msg;
  box.classList.remove("hidden");
}

function hideScannerError() {
  document.getElementById("scannerError").classList.add("hidden");
}

function normalizeWorkerUrl(value) {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== "/" && url.pathname !== "")
    ) {
      return "";
    }
    return url.origin;
  } catch {
    return "";
  }
}

function safeThumbnailDataUrl(value) {
  return typeof value === "string" &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value)
    ? value
    : "";
}