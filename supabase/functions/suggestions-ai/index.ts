// Public-facing AI assistance. Gemini and Supabase service credentials stay server-side.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const publishableKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ??
  (Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ? JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS")!).default : "");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY") ??
  (Deno.env.get("SUPABASE_SECRET_KEYS") ? JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")!).default : "");
const geminiApiKey = Deno.env.get("GEMINI_API_KEY")!;
const generationModel = "gemini-3.1-flash-lite";
const embeddingModel = "gemini-embedding-001";
const embeddingDimensions = 1536;

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function geminiRequest(model: string, method: string, body: unknown) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}?key=${encodeURIComponent(geminiApiKey)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message || `Gemini API request failed (${response.status})`;
    throw new Error(message);
  }
  return payload;
}
async function embedding(input: string, taskType: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT") {
  const result = await geminiRequest(`models/${embeddingModel}`, "embedContent", {
    content: { parts: [{ text: input }] },
    taskType,
    outputDimensionality: embeddingDimensions,
  });
  const values = result?.embedding?.values;
  if (!Array.isArray(values) || values.length !== embeddingDimensions) {
    throw new Error("Gemini returned an embedding with an unexpected dimension");
  }
  return values as number[];
}
async function quota(req: Request) {
  const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const fingerprint = await sha256("policy-suggestions-v1:" + ip);
  const response = await fetch(supabaseUrl + "/rest/v1/rpc/consume_policy_suggestions_ai_quota", {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json" },
    body: JSON.stringify({ p_fingerprint: fingerprint }),
  });
  if (!response.ok) throw new Error("Could not validate AI request quota");
  return await response.json() === true;
}
async function backfillMissingEmbeddings() {
  const response = await fetch(supabaseUrl + "/rest/v1/policy_suggestions?select=id,title,description&embedding=is.null&order=submitted_at.desc&limit=10", {
    headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
  });
  if (!response.ok) throw new Error("Could not load earlier suggestions for similarity indexing");
  const rows = await response.json() as { id: string; title: string; description: string }[];
  for (const row of rows) {
    const vector = await embedding(row.title + "\n" + row.description, "RETRIEVAL_DOCUMENT");
    const updated = await fetch(supabaseUrl + "/rest/v1/policy_suggestions?id=eq." + row.id, {
      method: "PATCH",
      headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ embedding: JSON.stringify(vector) }),
    });
    if (!updated.ok) throw new Error("Could not save an earlier suggestion embedding");
  }
}
async function findSimilar(vector: number[]) {
  const response = await fetch(supabaseUrl + "/rest/v1/rpc/find_similar_policy_suggestions", {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json" },
    body: JSON.stringify({ p_embedding: JSON.stringify(vector), p_limit: 5 }),
  });
  if (!response.ok) throw new Error("Similarity search is temporarily unavailable");
  const rows = await response.json() as { similarity: number }[];
  return rows.reduce((best, row) => Math.max(best, Number(row.similarity) || 0), 0);
}
async function indexSubmission(reference: string) {
  const found = await fetch(supabaseUrl + "/rest/v1/policy_suggestions?select=id,title,description,embedding&reference_code=eq." + encodeURIComponent(reference) + "&limit=1", {
    headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey },
  });
  if (!found.ok) throw new Error("Could not load submitted suggestion for indexing");
  const rows = await found.json();
  if (!rows.length) return false;
  if (rows[0].embedding) return true;
  const vector = await embedding(rows[0].title + "\n" + rows[0].description, "RETRIEVAL_DOCUMENT");
  const updated = await fetch(supabaseUrl + "/rest/v1/policy_suggestions?id=eq." + rows[0].id, {
    method: "PATCH",
    headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({ embedding: JSON.stringify(vector) }),
  });
  if (!updated.ok) throw new Error("Could not save suggestion embedding");
  return true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!publishableKey || req.headers.get("apikey") !== publishableKey) return json({ error: "Unauthorised request" }, 401);
  if (!geminiApiKey || !serviceKey) return json({ error: "AI service has not been configured by the administrator yet." }, 503);
  try {
    const body = await req.json();
    if (body.action === "index") {
      if (typeof body.reference_code !== "string" || !/^SG-[A-F0-9]{10}$/.test(body.reference_code)) return json({ error: "Invalid reference." }, 400);
      await indexSubmission(body.reference_code);
      return json({ indexed: true });
    }
    if (body.action !== "assist") return json({ error: "Unsupported action." }, 400);
    if (!await quota(req)) return json({ error: "The daily AI assistance limit has been reached. You can still submit your suggestion without AI." }, 429);
    const title = String(body.title || "").trim().slice(0, 180);
    const description = String(body.description || "").trim().slice(0, 8000);
    if (title.length < 8 || description.length < 30) return json({ error: "Please enter a title (at least 8 characters) and details (at least 30 characters) first." }, 400);

    const result = await geminiRequest(generationModel, "generateContent", {
      systemInstruction: {
        parts: [{
          text: "You are a careful policy-writing assistant for a public policy and research suggestions portal in Nepal. Improve clarity and structure without inventing facts, statistics, legal provisions, budgets, or evidence. Preserve the contributor's intended meaning. Use neutral, concise, implementable language. Do not turn an uncertain claim into a fact. Return a concise policy proposal. Classify into exactly one allowed category. Do not assess political affiliation or personal characteristics.",
        }],
      },
      contents: [{
        role: "user",
        parts: [{ text: "Original title: " + title + "\nOriginal idea: " + description }],
      }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 900,
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            polished_title: { type: "STRING" },
            problem_statement: { type: "STRING" },
            proposed_intervention: { type: "STRING" },
            expected_outcomes: { type: "STRING" },
            polished_description: { type: "STRING" },
            category: { type: "STRING", enum: ["Policy recommendation", "Research proposal", "Data request", "Platform feedback", "Other"] },
          },
          required: ["polished_title", "problem_statement", "proposed_intervention", "expected_outcomes", "polished_description", "category"],
        },
      },
    });
    const outputText = result?.candidates?.[0]?.content?.parts?.map((part: any) => part.text || "").join("").trim();
    if (!outputText) throw new Error("Gemini did not return a usable draft");
    const suggestion = JSON.parse(outputText);
    suggestion.polished_title = String(suggestion.polished_title).slice(0, 180);
    suggestion.polished_description = String(suggestion.polished_description).slice(0, 8000);
    await backfillMissingEmbeddings();
    const vector = await embedding(title + "\n" + description, "RETRIEVAL_QUERY");
    const bestSimilarity = await findSimilar(vector);
    return json({ suggestion, similarity: { possible_duplicate: bestSimilarity >= 0.84, score: Math.round(bestSimilarity * 100) } });
  } catch (error) {
    console.error("suggestions-ai error:", error);
    return json({ error: error instanceof Error ? error.message : "AI assistance failed." }, 500);
  }
});
