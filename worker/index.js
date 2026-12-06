/**
 * FloraScan AI - Cloudflare Worker API Proxy
 * Keeps the Pl@ntNet API key server-side and validates browser uploads.
 */

const MAX_REQUEST_BYTES = 11 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_ORGANS = new Set(["auto", "leaf", "flower", "fruit", "bark"]);

function jsonResponse(body, status, origin) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Origin",
  };
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function allowedOrigin(origin, env) {
  if (!origin || !env.ALLOWED_ORIGINS) return false;
  return env.ALLOWED_ORIGINS.split(",").some((value) => {
    const configured = value.trim();
    return configured !== "*" && configured === origin;
  });
}

async function readLimitedBody(request) {
  if (!request.body) {
    throw Object.assign(new Error("Missing request body"), { status: 400 });
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_REQUEST_BYTES) {
      await reader.cancel();
      throw Object.assign(new Error("Request too large"), { status: 413 });
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function isSupportedImage(bytes, type) {
  if (type === "image/jpeg") {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (type === "image/png") {
    return (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (type === "image/webp") {
    return (
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
    );
  }
  return false;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const originAllowed = allowedOrigin(origin, env);
    const corsHeaders = {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
    };

    if (request.method === "OPTIONS") {
      if (!originAllowed) return jsonResponse({ error: "Origin not allowed" }, 403);
      const requestedMethod = request.headers.get("Access-Control-Request-Method");
      if (requestedMethod !== "POST") {
        return jsonResponse({ error: "Method not allowed" }, 405, origin);
      }
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders,
          "Access-Control-Allow-Origin": origin,
          "Vary": "Origin",
        },
      });
    }

    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      if (origin && !originAllowed) {
        return jsonResponse({ error: "Origin not allowed" }, 403);
      }
      return jsonResponse(
        { status: "ok", configured: Boolean(env.PLANTNET_API_KEY) },
        200,
        originAllowed ? origin : null
      );
    }

    if (request.method !== "POST" || url.pathname !== "/api/identify") {
      return jsonResponse({ error: "Endpoint not found" }, 404, originAllowed ? origin : null);
    }
    if (!originAllowed) {
      return jsonResponse({ error: "Origin not allowed" }, 403);
    }
    if (!env.PLANTNET_API_KEY) {
      return jsonResponse({ error: "Service is not configured" }, 503, origin);
    }
    if (!env.IDENTIFY_RATE_LIMIT) {
      return jsonResponse({ error: "Service is not configured" }, 503, origin);
    }

    const clientIp = request.headers.get("CF-Connecting-IP");
    if (!clientIp) {
      return jsonResponse({ error: "Unable to verify request source" }, 403, origin);
    }
    try {
      const { success } = await env.IDENTIFY_RATE_LIMIT.limit({ key: clientIp });
      if (!success) {
        return jsonResponse({ error: "Rate limit exceeded. Try again shortly." }, 429, origin);
      }
    } catch {
      return jsonResponse({ error: "Request protection is temporarily unavailable" }, 503, origin);
    }

    if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("multipart/form-data;")) {
      return jsonResponse({ error: "Expected multipart form data" }, 415, origin);
    }

    try {
      const body = await readLimitedBody(request);
      const boundedRequest = new Request(request.url, {
        method: "POST",
        headers: { "Content-Type": request.headers.get("Content-Type") },
        body,
      });
      let incomingFormData;
      try {
        incomingFormData = await boundedRequest.formData();
      } catch {
        return jsonResponse({ error: "Invalid multipart request body" }, 400, origin);
      }
      const imageFile = incomingFormData.get("images");
      const organ = incomingFormData.get("organs") || "auto";

      if (!(imageFile instanceof File)) {
        return jsonResponse({ error: "A single image file is required" }, 400, origin);
      }
      if (imageFile.size === 0 || imageFile.size > MAX_IMAGE_BYTES) {
        return jsonResponse({ error: "Image must be between 1 byte and 10 MB" }, 413, origin);
      }
      if (typeof organ !== "string" || !ALLOWED_ORGANS.has(organ)) {
        return jsonResponse({ error: "Unsupported plant organ" }, 400, origin);
      }

      const imageBytes = new Uint8Array(await imageFile.arrayBuffer());
      if (!isSupportedImage(imageBytes, imageFile.type)) {
        return jsonResponse({ error: "Unsupported or invalid image file" }, 415, origin);
      }

      const plantNetForm = new FormData();
      plantNetForm.append(
        "images",
        new Blob([imageBytes], { type: imageFile.type }),
        "specimen"
      );
      plantNetForm.append("organs", organ);

      const plantNetUrl = new URL("https://my-api.plantnet.org/v2/identify/all");
      plantNetUrl.searchParams.set("include-related-images", "false");
      plantNetUrl.searchParams.set("no-reject", "false");
      plantNetUrl.searchParams.set("lang", "en");
      plantNetUrl.searchParams.set("api-key", env.PLANTNET_API_KEY);

      const plantNetResponse = await fetch(plantNetUrl, {
        method: "POST",
        body: plantNetForm,
        signal: AbortSignal.timeout(20000),
      });

      if (!plantNetResponse.ok) {
        const status = plantNetResponse.status === 429 ? 429 : 502;
        return jsonResponse(
          { error: "Plant identification service is temporarily unavailable" },
          status,
          origin
        );
      }

      const responseData = await plantNetResponse.json();
      return jsonResponse(responseData, 200, origin);
    } catch (err) {
      const status = err.status === 413 ? 413 : err.status === 400 ? 400 : 502;
      const message =
        status === 413
          ? "Request is too large"
          : status === 400
          ? "Invalid request body"
          : "Proxy error while communicating with the plant identification service";
      return jsonResponse({ error: message }, status, origin);
    }
  },
};
