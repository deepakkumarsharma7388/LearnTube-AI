import Recording from "../models/Recording.js";
import {
  generateLectureNotes,
  answerFromLectures
} from "./aiService.js";
import { getTranscript } from "./transcriptService.js";

// Retry configuration
const MAX_ATTEMPTS = 4;
const RETRY_DELAYS = [2000, 4000, 8000];

// Wait utility
const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

// Identify temporary Gemini API errors
const isRetryableError = (error) => {
  const message = String(error?.message || "").toLowerCase();

  const status = String(
    error?.status ||
    error?.statusCode ||
    error?.code ||
    ""
  ).toUpperCase();

  const retryableStatuses = [
    "429",
    "500",
    "502",
    "503",
    "504",
    "UNAVAILABLE",
    "RESOURCE_EXHAUSTED",
    "INTERNAL"
  ];

  if (retryableStatuses.includes(status)) {
    return true;
  }

  return (
    /429|500|502|503|504/.test(message) ||
    message.includes("unavailable") ||
    message.includes("high demand") ||
    message.includes("overloaded") ||
    message.includes("resource exhausted") ||
    message.includes("temporarily unavailable")
  );
};

// Automatic retry wrapper
const withRetry = async (operation, label = "AI request") => {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      console.log(
        `${label}: Attempt ${attempt}/${MAX_ATTEMPTS}`
      );

      return await operation();

    } catch (error) {
      const shouldRetry = isRetryableError(error);
      const isLastAttempt = attempt === MAX_ATTEMPTS;

      if (!shouldRetry || isLastAttempt) {
        console.error(
          `${label} failed:`,
          error.message
        );

        throw error;
      }

      const delay = RETRY_DELAYS[attempt - 1];

      console.log(
        `${label} temporarily failed. Retrying in ${delay / 1000}s...`
      );

      await sleep(delay);
    }
  }
};

// Extract keywords from notes
const extractKeywords = (text = "") => {
  const ignoredWords = [
    "the", "and", "for", "with", "that",
    "this", "from", "you", "are", "was",
    "will", "have", "has", "about", "into",
    "your", "they", "their", "then", "than",
    "what", "when", "where", "which",
    "lecture", "day"
  ];

  const words =
    text.toLowerCase().match(
      /[a-z0-9][a-z0-9+#.-]{2,}/g
    ) || [];

  return [
    ...new Set(
      words.filter((word) => !ignoredWords.includes(word))
    )
  ].slice(0, 100);
};

// Process a single recording
export const processRecording = async (id) => {
  const rec = await Recording.findById(id);

  if (!rec) {
    console.error("Recording not found:", id);
    return;
  }

  try {
    await Recording.findByIdAndUpdate(id, {
      status: "processing",
      aiError: ""
    });

    console.log(
      `Starting AI processing: Day ${rec.day} - ${rec.title}`
    );

    // Get transcript
    const transcript =
      rec.transcript ||
      await getTranscript({
        url: rec.url,
        source: rec.source
      });

    if (!transcript || !transcript.trim()) {
      throw new Error("No transcript found for this lecture.");
    }

    // Save transcript first, so a retry never needs to fetch it again
    if (!rec.transcript) {
      await Recording.findByIdAndUpdate(id, { transcript });
    }

    // Generate notes (aiService handles retry + model fallback)
    const notes = await generateLectureNotes({
      title: rec.title,
      day: rec.day,
      transcript
    });

    if (!notes) {
      throw new Error("AI returned empty lecture notes.");
    }

    // Extract keywords
    const keywords = extractKeywords(
      `${rec.title} ${rec.topics.join(" ")} ${notes}`
    );

    // Save successful result
    await Recording.findByIdAndUpdate(id, {
      transcript,
      notes,
      keywords,
      status: "ready",
      processedAt: new Date(),
      aiError: ""
    });

    console.log(
      `AI processing completed successfully: ${rec.title}`
    );

    return {
      success: true,
      id,
      message: "Lecture notes generated successfully."
    };

  } catch (error) {
    console.error(
      `AI processing failed for ${rec.title}:`,
      error.message
    );

    // Save failure status
    await Recording.findByIdAndUpdate(id, {
      status: "error",
      aiError: error.message || "AI processing failed"
    });

    return {
      success: false,
      id,
      message: error.message
    };
  }
};

// Answer questions using processed lectures
export const answerQuestion = async (question) => {
  const words = [
    ...new Set(
      question.toLowerCase().match(/[a-z0-9+#.-]{3,}/g) || []
    )
  ];

  const records = await Recording.find({
    status: "ready"
  })
    .sort({ day: 1 })
    .lean();

  const scored = records.map((r) => {
    const hay =
      `${r.title} ${r.topics.join(" ")} ` +
      `${r.keywords.join(" ")} ${r.notes}`.toLowerCase();

    const score = words.reduce(
      (total, word) =>
        total + (hay.includes(word) ? 1 : 0),
      0
    );

    return { r, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const selected = scored
    .filter((item) => item.score > 0)
    .slice(0, 12);

  const fallback = scored.slice(0, 6);

  const results = selected.length ? selected : fallback;

  const rows = results
    .map(({ r }) => `
--- Day ${r.day}: ${r.title} ---
Topics: ${r.topics.join(", ")}

Notes:
${r.notes}

Transcript excerpt:
${r.transcript.slice(0, 5000)}
`)
    .join("\n");

  if (!rows) {
    return {
      answer:
        "There are no AI-processed lectures yet. Import a lecture and wait for its notes to be generated.",
      sources: []
    };
  }

  // AI answer with automatic retry
  const answer = await withRetry(
    () =>
      answerFromLectures({
        question,
        context: rows.slice(0, 70000)
      }),
    "AI Chat"
  );

  return {
    answer,
    sources: results.map(({ r }) => ({
      id: r._id,
      day: r.day,
      title: r.title
    }))
  };
};