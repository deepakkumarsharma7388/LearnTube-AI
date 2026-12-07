import { GoogleGenAI } from "@google/genai";

// ------------------------------------
// Gemini Configuration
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

// Primary model + fallback models (tried in order when one is overloaded)
// .env: GEMINI_MODEL=...   GEMINI_FALLBACK_MODELS=model-a,model-b
const getModels = () => {
  const primary = process.env.GEMINI_MODEL || "gemini-3.8-flash";

  const fallbacks = (
    process.env.GEMINI_FALLBACK_MODELS ||
    "gemini-3.5-flash-lite"
  )
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);

  return [...new Set([primary, ...fallbacks])];
};

// ------------------------------------
// Helper Functions
// ------------------------------------

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

const getErrorStatus = (error) => {
  return Number(
    error?.status ||
    error?.code ||
    error?.response?.status ||
    0
  );
};

const isRetryableError = (error) => {
  const status = getErrorStatus(error);

  const message = String(
    error?.message || ""
  ).toLowerCase();

  return (
    [408, 429, 500, 502, 503, 504].includes(status) ||
    /unavailable|high demand|overloaded|timeout|temporarily unavailable/.test(message)
  );
};

// ------------------------------------
// Gemini Generate Function
// With Automatic Retry
// ------------------------------------

const generate = async (prompt) => {
  const ai = getAI();
  const models = getModels();

  // Rounds: each round tries every model once, then waits and tries again
  const maxRounds = 4;
  let lastError;

  for (let round = 1; round <= maxRounds; round++) {
    for (const model of models) {
      try {
        console.log(
          `Gemini request: model=${model} round=${round}/${maxRounds}`
        );

        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            temperature: 0.2,
            maxOutputTokens: 8000
          }
        });

        const result = (response.text || "").trim();

        if (!result) {
          throw new Error("Gemini returned an empty response.");
        }

        console.log(`Gemini response OK (model=${model}).`);
        return result;

      } catch (error) {
        lastError = error;
        const status = getErrorStatus(error);

        console.error(
          `Gemini error (model=${model}, round=${round}):`,
          error.message
        );

        // Model name wrong / not available -> just try next model
        if (status === 404) continue;

        // Non-temporary error (bad key, bad request...) -> stop immediately
        if (!isRetryableError(error)) {
          throw new Error(
            `Gemini AI processing failed: ${error.message || "Unknown API error"}`
          );
        }

        // Temporary error -> move on to next fallback model right away
      }
    }

    if (round < maxRounds) {
      // 5s, 10s, 20s (+ jitter) before trying the whole model list again
      const delay =
        Math.min(5000 * Math.pow(2, round - 1), 30000) +
        Math.floor(Math.random() * 1000);

      console.log(
        `All models busy. Retrying in ${(delay / 1000).toFixed(1)}s...`
      );

      await sleep(delay);
    }
  }

  throw new Error(
    `Gemini AI processing failed: ${lastError?.message || "All models unavailable"}`
  );
};

// ------------------------------------
// Generate Lecture Notes
// ------------------------------------

export const generateLectureNotes = async ({
  title,
  day,
  transcript
}) => {

  if (!transcript?.trim()) {
    throw new Error(
      "Lecture transcript is empty."
    );
  }

  const prompt = `
You are the AI study-notes engine for a private 90-day Advanced Digital Marketing course.

Lecture: Day ${day || "?"} — ${title}

Your task is to create accurate, detailed study notes ONLY from the supplied lecture transcript.

IMPORTANT RULES:

- Do not invent facts.
- Do not add information that was not taught.
- If something is unclear or absent, clearly mention it.
- Preserve the lecturer's original meaning.
- Explain concepts in simple language.
- Keep useful examples, tools, numbers, definitions and procedures.
- Make notes useful for future revision.

Return clean Markdown using exactly these sections:

# Lecture Summary

# What Was Taught

# Key Concepts

# Step-by-Step / Framework

# Examples Mentioned

# Practical Action Items

# Important Terms

# Quick Revision

# Questions to Test Myself

TRANSCRIPT:

${transcript}
`;

  return generate(prompt);
};

// ------------------------------------
// Answer Questions From Lectures
// ------------------------------------

export const answerFromLectures = async ({
  question,
  context
}) => {

  if (!question?.trim()) {
    throw new Error(
      "Question is required."
    );
  }

  if (!context?.trim()) {
    throw new Error(
      "Lecture context is empty."
    );
  }

  const prompt = `
You are a private AI study assistant for a 90-day Digital Marketing course.

Your task is to answer the user's question using ONLY the supplied lecture material.

RULES:

1. Do not invent information.
2. If the answer is not supported by the supplied lectures, clearly say so.
3. Explain the answer in simple but complete language.
4. Mention relevant Day numbers and lecture titles when supported.
5. If multiple lectures support the answer, combine them logically.
6. Do not claim that a topic was taught unless the supplied material supports it.
7. Use headings and bullet points wherever useful.
8. Provide practical examples only when supported by the lecture material.

USER QUESTION:

${question}

LECTURE MATERIAL:

${context}
`;

  return generate(prompt);
};