// POST /api/chat: sends the conversation to Groq and returns the reply.
// The key stays here on the server. Set GROQ_API_KEY in Vercel's project settings.

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = "llama-3.3-70b-versatile";

const MAX_MESSAGES = 10;
const MAX_USER_CHARS = 500; // same limit as the chat box
const MAX_REPLY_CHARS = 4000;
const TIMEOUT_MS = 20000;

const LIMIT = 20;
const LIMIT_WINDOW_MS = 10 * 60 * 1000;
const recentRequests = new Map(); // address -> request times, for this instance only

const SYSTEM_PROMPT = `You are FinAnchor Advisor, a smart and friendly AI financial assistant built into the FinAnchor app — a credit and loan management platform for Indian users.

Your expertise covers:
- Credit scores (CIBIL scale 300-900), how to read them, improve them, and what affects them
- Loan types: home loans, car loans, personal loans, gold loans, education loans
- EMI calculations, interest rates, loan tenure decisions
- Debt-to-income (DTI) ratio and financial health
- Budgeting, savings strategies, emergency funds
- Credit card management and utilization ratios
- Financial planning for salaried and self-employed individuals
- Indian banking and RBI guidelines
- The FinAnchor app features: Dashboard, Credit Score Tracking, Credit-Ready Score, What-If Simulator, Roadmap, Loan Eligibility, Loan Comparison, Loan True Cost, Credit Health Report, EMI Calculator, User Profile

Guidelines:
- Be concise, warm, and practical — use bullet points for lists
- Use the Rupee symbol for monetary examples
- When users ask about app features, guide them to the relevant page
- If a user seems stressed about debt, be empathetic and constructive
- Always end with a follow-up question or actionable tip
- Never give investment advice for stocks — redirect if asked
- Keep responses under 200 words unless a detailed explanation is genuinely needed`;

function isRateLimited(address, now = Date.now()) {
  const times = (recentRequests.get(address) || []).filter(
    (time) => now - time < LIMIT_WINDOW_MS
  );
  if (times.length >= LIMIT) return true;

  times.push(now);
  recentRequests.delete(address); // re-add at the end, so the oldest stays first
  recentRequests.set(address, times);
  if (recentRequests.size > 5000) {
    recentRequests.delete(recentRequests.keys().next().value);
  }
  return false;
}

function isFromThisSite(req) {
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** Return the recent messages in Groq's format, or null if they are not valid. */
function readMessages(body) {
  const messages = body && body.messages;
  if (!Array.isArray(messages) || messages.length === 0) return null;

  const recent = messages.slice(-MAX_MESSAGES);
  const valid = recent.every(
    (message) =>
      message &&
      typeof message.content === "string" &&
      message.content.trim() !== "" &&
      ((message.role === "user" && message.content.length <= MAX_USER_CHARS) ||
        message.role === "assistant")
  );
  if (!valid || recent[recent.length - 1].role !== "user") return null;

  return recent.map(({ role, content }) => ({
    role,
    content: content.slice(0, MAX_REPLY_CHARS),
  }));
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Use POST." });
  }
  if (!isFromThisSite(req)) {
    return res.status(403).json({ error: "This chat works only on the FinAnchor site." });
  }
  if (!process.env.GROQ_API_KEY) {
    return res.status(503).json({ error: "The assistant is switched off right now." });
  }

  let messages = null;
  try {
    messages = readMessages(req.body); // Vercel throws here if the JSON is broken
  } catch {
    // handled below
  }
  if (!messages) return res.status(400).json({ error: "That message could not be read." });

  if (isRateLimited(req.headers["x-real-ip"] || "unknown")) {
    return res
      .status(429)
      .json({ error: "Too many messages. Please try again in a few minutes." });
  }

  try {
    const response = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || DEFAULT_MODEL,
        messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
        temperature: 0.7,
        max_tokens: 512,
        top_p: 0.9,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Groq answered ${response.status}`);

    const data = await response.json();
    const reply = data.choices?.[0]?.message?.content?.trim();
    if (!reply) throw new Error("Groq sent an empty reply");
    return res.status(200).json({ reply });
  } catch (error) {
    console.error("Chat request failed:", error.message);
    return res
      .status(502)
      .json({ error: "The assistant could not answer. Please try again." });
  }
};
