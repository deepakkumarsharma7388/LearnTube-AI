import Recording from "../models/Recording.js";
import { parseRecordings } from "../utils/parser.js";

// Get real YouTube video title (no API key needed)
const fetchYouTubeTitle = async (url) => {
  if (!/youtube\.com|youtu\.be/i.test(url)) return "";

  try {
    const r = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`,
      { signal: AbortSignal.timeout(5000) }
    );

    if (!r.ok) return "";

    const j = await r.json();
    return String(j.title || "").trim();
  } catch {
    return "";
  }
};
import {
  processRecording,
  answerQuestion
} from "../services/recordingService.js";

// Get all recordings
export const getRecordings = async (req, res) => {
  try {
    const recordings = await Recording.find()
      .sort({ day: 1, createdAt: 1 })
      .lean();

    return res.json(recordings);
  } catch (error) {
    console.error("Get recordings error:", error);
    return res.status(500).json({
      message: error.message
    });
  }
};

// Get single recording
export const getRecording = async (req, res) => {
  try {
    const recording = await Recording.findById(req.params.id).lean();

    if (!recording) {
      return res.status(404).json({
        message: "Recording not found"
      });
    }

    return res.json(recording);
  } catch (error) {
    console.error("Get recording error:", error);
    return res.status(500).json({
      message: error.message
    });
  }
};

// Import recordings
export const importRecordings = async (req, res) => {
  try {
    const { text } = req.body;

    if (!text || !text.trim()) {
      return res.status(400).json({
        message: "Text is required"
      });
    }

    // Parse YouTube / Google Drive URLs
    const items = parseRecordings(text);

    if (!items || !items.length) {
      return res.status(400).json({
        message: "No lecture URLs found in the imported text."
      });
    }

    const added = [];
    const skipped = [];
    const errors = [];

    // Next free day number for links pasted without "Day N"
    const lastRec = await Recording.findOne().sort({ day: -1 }).lean();
    let nextDay = (lastRec?.day || 0) + 1;

    for (const item of items) {
      try {
        // Validate URL
        if (!item.url) {
          errors.push({
            title: item.title || "Unknown lecture",
            message: "Lecture URL is missing"
          });
          continue;
        }

        const normalizedUrl = String(item.url).trim();

        // Check duplicate
        const exists = await Recording.findOne({
          url: normalizedUrl
        });

        if (exists) {
          skipped.push(normalizedUrl);
          continue;
        }

        // No "Day N" in pasted text -> continue after the last saved day
        if (!item.hasDay) {
          item.day = nextDay++;
        }

        // No title in pasted text -> use the real YouTube video title
        if (!item.hasTitle) {
          const ytTitle = await fetchYouTubeTitle(normalizedUrl);
          item.title = ytTitle || `Lecture ${item.day}`;
        }

        // Prepare recording data
        const recordingData = {
          day: Number(item.day),
          title: String(
            item.title || `Lecture Day ${item.day}`
          ).trim(),

          // Fix: original is a required schema field
          original: String(
            item.original || normalizedUrl
          ).trim(),

          url: normalizedUrl,

          source: item.source || "Other",
          topics: item.topics || [],
          status: "pending",
          transcript: "",
          notes: "",
          keywords: [],
          aiError: "",
          processedAt: null
        };

        // Validate required fields
        if (
          !Number.isInteger(recordingData.day) ||
          recordingData.day < 1
        ) {
          errors.push({
            url: normalizedUrl,
            message: "Valid lecture day is required"
          });
          continue;
        }

        if (!recordingData.title || !recordingData.original) {
          errors.push({
            url: normalizedUrl,
            message: "Lecture title or original URL is missing"
          });
          continue;
        }

        // Save recording
        const created = await Recording.create(recordingData);

        added.push(created);

        // Start AI processing in background
        processRecording(created._id).catch((error) => {
          console.error(
            `AI processing failed for ${created._id}:`,
            error
          );
        });

      } catch (error) {
        console.error("Individual recording import error:", error);

        errors.push({
          url: item.url || "",
          message: error.message
        });
      }
    }

    return res.status(202).json({
      success: true,
      added: added.length,
      skipped: skipped.length,
      failed: errors.length,
      ids: added.map((item) => item._id),
      errors,
      message: "Import completed. AI processing started for added lectures."
    });

  } catch (error) {
    console.error("Import recordings error:", error);

    return res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Process single recording
export const processOne = async (req, res) => {
  try {
    const recording = await Recording.findById(req.params.id);

    if (!recording) {
      return res.status(404).json({
        message: "Recording not found"
      });
    }

    processRecording(recording._id).catch((error) => {
      console.error("Processing error:", error);
    });

    return res.status(202).json({
      message: "AI processing started"
    });

  } catch (error) {
    console.error("Process recording error:", error);

    return res.status(500).json({
      message: error.message
    });
  }
};

// Delete single recording
export const deleteRecording = async (req, res) => {
  try {
    const recording = await Recording.findByIdAndDelete(
      req.params.id
    );

    if (!recording) {
      return res.status(404).json({
        message: "Recording not found"
      });
    }

    return res.json({
      success: true,
      message: "Recording deleted successfully"
    });

  } catch (error) {
    console.error("Delete recording error:", error);

    return res.status(500).json({
      message: error.message
    });
  }
};

// Delete all recordings
export const deleteAllRecordings = async (req, res) => {
  try {
    await Recording.deleteMany({});

    return res.json({
      success: true,
      message: "All recordings deleted successfully"
    });

  } catch (error) {
    console.error("Delete all recordings error:", error);

    return res.status(500).json({
      message: error.message
    });
  }
};

// Ask AI questions
export const askAI = async (req, res) => {
  try {
    const { question } = req.body;

    if (!question || !question.trim()) {
      return res.status(400).json({
        message: "Question is required"
      });
    }

    const answer = await answerQuestion(question);

    return res.json(answer);

  } catch (error) {
    console.error("Ask AI error:", error);

    return res.status(500).json({
      message: error.message
    });
  }
};