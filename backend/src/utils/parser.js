export const detectSource = (url = "") => {
  if (/youtube\.com|youtu\.be/i.test(url)) {
    return "YouTube";
  }

  if (/drive\.google\.com/i.test(url)) {
    return "Google Drive";
  }

  return "Other";
};

// Detect topics from lecture title and text
export const detectTopics = (raw = "") => {
  const text = raw.toLowerCase();

  const topicMap = [
    ["instagram", "Instagram Marketing"],
    ["facebook", "Facebook Marketing"],
    ["social media", "Social Media"],
    ["wordpress", "WordPress"],
    ["email", "Email Marketing"],
    ["seo", "SEO"],
    ["google ads", "Google Ads"],
    ["meta ads", "Meta Ads"],
    ["content", "Content Strategy"],
    ["analytics", "Analytics"],
    ["ai", "AI Marketing"],
    ["automation", "Automation"],
    ["branding", "Branding"],
    ["copywriting", "Copywriting"],
    ["lead generation", "Lead Generation"]
  ];

  const topics = topicMap
    .filter(([key]) => text.includes(key))
    .map(([, label]) => label);

  return topics.length
    ? [...new Set(topics)]
    : ["AI topic indexing"];
};

// Extract URLs
const urlRegex = /https?:\/\/[^\s<>"']+/gi;

const cleanUrl = (url) => {
  return url.replace(/[),.;]+$/, "");
};

// Parse imported lectures
export const parseRecordings = (text = "") => {
  if (!text || typeof text !== "string") {
    return [];
  }

  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  const recordings = [];

  let currentDay = null;
  let currentTitle = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Detect Day number
    const dayMatch = line.match(/\bday\s*[-:#]?\s*(\d{1,3})\b/i);

    if (dayMatch) {
      currentDay = Number(dayMatch[1]);

      // Remove Day number from title
      currentTitle = line
        .replace(/\bday\s*[-:#]?\s*\d{1,3}\b/i, "")
        .trim();
    }

    // Extract URLs from current line
    const matches = [...line.matchAll(urlRegex)];

    for (const match of matches) {
      const url = cleanUrl(match[0]);

      if (!url) continue;

      // Check duplicate within current input
      if (recordings.some(item => item.url === url)) {
        continue;
      }

      // Extract title
      let title = currentTitle;

      if (!title) {
        title = lines
          .slice(Math.max(0, i - 2), i)
          .reverse()
          .find(previousLine =>
            !/^day\s*[-:#]?\s*\d+/i.test(previousLine) &&
            !/^https?:\/\//i.test(previousLine)
          );
      }

      const hasTitle = Boolean(title);
      title = title || `Lecture ${recordings.length + 1}`;

      // Assign day
      // If no Day is provided, use sequential numbering
      const day = currentDay || recordings.length + 1;

      // Original imported content
      const original = [
        currentDay ? `Day ${currentDay}` : "",
        title,
        url
      ]
        .filter(Boolean)
        .join(" | ");

      const source = detectSource(url);

      recordings.push({
        hasDay: Boolean(currentDay),
        hasTitle,
        day,
        title,
        original,
        url,
        source,
        topics: detectTopics(`${title} ${original}`)
      });
    }
  }

  return recordings;
};