import fs from "fs";
import os from "os";
import path from "path";
import { YouTubeTranscriptApi } from "youtube-transcript-ts";
import {
  GoogleGenAI,
  createUserContent,
  createPartFromUri
} from "@google/genai";

// Fresh client per attempt (optional proxy: YT_PROXY=http://user:pass@host:port in .env)
const createYT = () =>
  new YouTubeTranscriptApi(
    process.env.YT_PROXY
      ? {
          proxy: {
            enabled: true,
            http: process.env.YT_PROXY,
            https: process.env.YT_PROXY
          }
        }
      : {}
  );

const MAX_MEDIA_BYTES = Number(
  process.env.MAX_MEDIA_BYTES || 100000000
);

const GEMINI_MODEL =
  process.env.GEMINI_MODEL || "gemini-3.8-flash";

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

// ------------------------------------
// YouTube URL ID extraction
// ------------------------------------

const youtubeId = (url) => {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "");

    if (host === "youtu.be") {
      return parsed.pathname.split("/").filter(Boolean)[0] || null;
    }

    if (
      host !== "youtube.com" &&
      host !== "m.youtube.com" &&
      host !== "youtube-nocookie.com"
    ) {
      return null;
    }

    const id =
      parsed.searchParams.get("v") ||
      parsed.pathname.match(
        /^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/
      )?.[1];

    return id && /^[A-Za-z0-9_-]{11}$/.test(id)
      ? id
      : null;
  } catch {
    return null;
  }
};

// ------------------------------------
// Google Drive ID extraction
// ------------------------------------

const driveId = (url) => {
  try {
    const parsed = new URL(url);

    const id =
      parsed.searchParams.get("id") ||
      parsed.pathname.match(
        /\/file\/d\/([A-Za-z0-9_-]+)/
      )?.[1];

    return id || null;
  } catch {
    return null;
  }
};

// ------------------------------------
// Gemini client
// ------------------------------------

const getAI = () => {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      "GEMINI_API_KEY is missing in backend/.env"
    );
  }

  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY
  });
};

// ------------------------------------
// MIME type detection
// ------------------------------------

const getMediaInfo = (contentType, url) => {
  const cleanType = contentType
    .split(";")[0]
    .trim()
    .toLowerCase();

  const extension = path.extname(
    new URL(url).pathname
  ).toLowerCase();

  const mimeMap = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".mpeg": "video/mpeg",
    ".mpg": "video/mpeg"
  };

  const validTypes = [
    "audio/mpeg",
    "audio/wav",
    "audio/mp4",
    "audio/aac",
    "audio/ogg",
    "audio/flac",
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/mpeg"
  ];

  const mimeType =
    validTypes.includes(cleanType)
      ? cleanType
      : mimeMap[extension];

  if (!mimeType) {
    throw new Error(
      `Unsupported media format. Detected content type: ${cleanType || "unknown"}.`
    );
  }

  const ext = extension || (
    mimeType === "audio/mpeg" ? ".mp3" :
    mimeType === "audio/wav" ? ".wav" :
    mimeType === "audio/mp4" ? ".m4a" :
    mimeType === "audio/aac" ? ".aac" :
    mimeType === "audio/ogg" ? ".ogg" :
    mimeType === "audio/flac" ? ".flac" :
    mimeType === "video/mp4" ? ".mp4" :
    mimeType === "video/quicktime" ? ".mov" :
    mimeType === "video/webm" ? ".webm" :
    ".mpeg"
  );

  return { mimeType, ext };
};

// ------------------------------------
// Download Google Drive media
// ------------------------------------

async function downloadDriveFile(url) {
  const id = driveId(url);

  if (!id) {
    throw new Error(
      "Invalid Google Drive URL. Use a valid file sharing link."
    );
  }

  const downloadUrl =
    `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;

  const response = await fetch(downloadUrl, {
    redirect: "follow",
    signal: AbortSignal.timeout(120000)
  });

  if (!response.ok) {
    throw new Error(
      `Google Drive download failed: HTTP ${response.status}. Check file permissions.`
    );
  }

  const contentType =
    response.headers.get("content-type") || "";

  if (
    contentType.includes("text/html") ||
    contentType.includes("text/plain")
  ) {
    throw new Error(
      "Google Drive returned a confirmation or access page instead of media. Make sure the file is accessible to anyone with the link."
    );
  }

  const contentLength = Number(
    response.headers.get("content-length") || 0
  );

  if (contentLength > MAX_MEDIA_BYTES) {
    throw new Error(
      `Media exceeds the configured ${Math.round(MAX_MEDIA_BYTES / 1000000)} MB limit.`
    );
  }

  const { mimeType, ext } = getMediaInfo(
    contentType || "application/octet-stream",
    url
  );

  const buffer = Buffer.from(
    await response.arrayBuffer()
  );

  if (!buffer.length) {
    throw new Error("Downloaded media file is empty.");
  }

  if (buffer.length > MAX_MEDIA_BYTES) {
    throw new Error(
      `Media exceeds the configured ${Math.round(MAX_MEDIA_BYTES / 1000000)} MB limit.`
    );
  }

  // Reject HTML content even if server sends an incorrect MIME type
  const header = buffer
    .subarray(0, 100)
    .toString("utf8")
    .trim()
    .toLowerCase();

  if (
    header.startsWith("<!doctype html") ||
    header.startsWith("<html")
  ) {
    throw new Error(
      "Google Drive returned an HTML page instead of the actual media file."
    );
  }

  const file = path.join(
    os.tmpdir(),
    `learntube-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`
  );

  await fs.promises.writeFile(file, buffer);

  console.log(
    `Drive media downloaded: ${(buffer.length / 1000000).toFixed(2)} MB`
  );

  return {
    file,
    mimeType
  };
}

// ------------------------------------
// Upload media to Gemini
// ------------------------------------

async function uploadToGemini(file, mimeType) {
  const ai = getAI();

  console.log("Uploading media to Gemini...");

  const uploaded = await ai.files.upload({
    file,
    config: {
      mimeType
    }
  });

  if (!uploaded?.name || !uploaded?.uri) {
    throw new Error(
      "Gemini media upload failed. File information is missing."
    );
  }

  console.log("Gemini upload completed:", uploaded.name);

  return uploaded;
}

// ------------------------------------
// Wait for Gemini media processing
// ------------------------------------

async function waitForGeminiFile(ai, uploaded) {
  let file = uploaded;

  const maxAttempts = 60;

  for (let i = 0; i < maxAttempts; i++) {
    const state = String(
      file.state?.toString?.() || file.state || ""
    ).toUpperCase();

    if (state === "ACTIVE") {
      console.log("Gemini media is ready.");
      return file;
    }

    if (state === "FAILED") {
      throw new Error(
        "Gemini could not process the uploaded media file."
      );
    }

    if (!state) {
      throw new Error(
        "Gemini returned an unknown media processing state."
      );
    }

    console.log(
      `Waiting for Gemini media processing: ${state} (${i + 1}/${maxAttempts})`
    );

    await sleep(5000);

    file = await ai.files.get({
      name: uploaded.name
    });
  }

  throw new Error(
    "Gemini media processing timed out after 5 minutes."
  );
}

// ------------------------------------
// Transcribe Google Drive media
// ------------------------------------

async function transcribeDriveMedia(file, mimeType) {
  const ai = getAI();

  const uploaded = await uploadToGemini(
    file,
    mimeType
  );

  const readyFile = await waitForGeminiFile(
    ai,
    uploaded
  );

  console.log("Starting Gemini transcription...");

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,

    contents: createUserContent([
      `
You are an accurate lecture transcription engine.

Transcribe the entire supplied audio/video recording.

Instructions:

1. Return the spoken content as a transcript.
2. Preserve the original meaning and sequence.
3. Include important technical terminology.
4. Preserve numbers, definitions, examples and tool names.
5. Do not summarize or explain.
6. Do not invent missing words.
7. Mark unclear speech as [unclear].
8. Keep the original language wherever possible.
9. Do not skip sections intentionally.

Return only the transcript.
      `,
      createPartFromUri(
        readyFile.uri,
        readyFile.mimeType || mimeType
      )
    ]),

    config: {
      temperature: 0.1,
      maxOutputTokens: 8192
    }
  });

  const transcript = response.text || "";

  if (!transcript.trim()) {
    throw new Error(
      "Gemini could not extract a transcript from this media file."
    );
  }

  return transcript.trim();
}

// ------------------------------------
// YouTube transcript
// ------------------------------------

async function getYouTubeTranscript(url) {
  const id = youtubeId(url);

  if (!id) {
    throw new Error("Invalid YouTube URL.");
  }

  const maxAttempts = 4;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      console.log(
        `Fetching YouTube transcript: ${id} (attempt ${attempt}/${maxAttempts})`
      );

      const response = await createYT().fetchTranscript(id, {
        languages: ["en", "hi"]
      });

      const snippets = response?.transcript?.snippets || [];

      const transcript = snippets
        .map((snippet) => snippet.text || "")
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

      if (!transcript) {
        throw new Error("No YouTube captions were available.");
      }

      console.log(
        `YouTube transcript fetched: ${snippets.length} segments`
      );

      return transcript;

    } catch (error) {
      lastError = error;
      const msg = String(error?.message || "").toLowerCase();

      // Only network problems are worth retrying.
      // "no captions", "disabled", "unavailable video" will not change.
      const temporary =
        /timeout|timed out|econnreset|econnaborted|etimedout|eai_again|enotfound|socket|network|429|5\d\d/.test(msg);

      console.error(
        `YouTube transcript error (attempt ${attempt}):`,
        error.message
      );

      if (!temporary || attempt === maxAttempts) break;

      const delay = 3000 * attempt;
      console.log(`Retrying YouTube in ${delay / 1000}s...`);
      await sleep(delay);
    }
  }

  throw new Error(
    `YouTube transcript could not be fetched: ${lastError?.message || "Unknown error"}`
  );
}

// ------------------------------------
// Fallback: let Gemini read the public YouTube video directly.
// Used when YouTube blocks the server (common on Render/Vercel/AWS IPs).
// ------------------------------------

async function transcribeYouTubeWithGemini(url) {
  const ai = getAI();

  const models = [
    ...new Set([
      process.env.GEMINI_MODEL || "gemini-3.8-flash",
      ...(process.env.GEMINI_FALLBACK_MODELS || "gemini-3.5-flash-lite")
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean)
    ])
  ];

  const id = youtubeId(url);
  const videoUrl = `https://www.youtube.com/watch?v=${id}`;

  const prompt = `
You are an accurate lecture transcription engine.

Transcribe the spoken content of this video.

1. Return only the transcript, in the original language(s) spoken.
2. Keep the original meaning and order. Do not summarize or explain.
3. Preserve numbers, tool names, definitions and examples.
4. Mark unclear speech as [unclear].
5. Do not invent missing words.
  `;

  let lastError;

  for (let round = 1; round <= 2; round++) {
    for (const model of models) {
      try {
        console.log(`Gemini YouTube transcription: model=${model}`);

        const response = await ai.models.generateContent({
          model,
          contents: createUserContent([
            prompt,
            { fileData: { fileUri: videoUrl } }
          ]),
          config: {
            temperature: 0.1,
            maxOutputTokens: 30000
          }
        });

        const text = (response.text || "").trim();

        if (!text) throw new Error("Gemini returned an empty transcript.");

        return text;

      } catch (error) {
        lastError = error;
        console.error(
          `Gemini YouTube transcription error (model=${model}):`,
          error.message
        );
      }
    }

    if (round < 2) await sleep(5000);
  }

  throw new Error(lastError?.message || "Gemini could not read this video.");
}

// ------------------------------------
// Main transcript service
// ------------------------------------

export const getTranscript = async ({
  url,
  source
}) => {
  if (!url) {
    throw new Error("Lecture URL is required.");
  }

  if (source === "YouTube") {
    try {
      return await getYouTubeTranscript(url);
    } catch (captionError) {
      console.error(
        "YouTube captions failed, trying Gemini video fallback:",
        captionError.message
      );

      try {
        return await transcribeYouTubeWithGemini(url);
      } catch (geminiError) {
        throw new Error(
          `${captionError.message} | Gemini fallback failed: ${geminiError.message}`
        );
      }
    }
  }

  if (source === "Google Drive") {
    let media;

    try {
      media = await downloadDriveFile(url);

      const transcript = await transcribeDriveMedia(
        media.file,
        media.mimeType
      );

      if (!transcript) {
        throw new Error(
          "Generated transcript is empty."
        );
      }

      console.log(
        "Google Drive transcription completed."
      );

      return transcript;

    } finally {
      if (media?.file) {
        await fs.promises.unlink(
          media.file
        ).catch(() => {});

        console.log("Temporary media file deleted.");
      }
    }
  }

  throw new Error(
    "Automatic transcription is supported only for YouTube captions and accessible Google Drive audio/video files."
  );
};