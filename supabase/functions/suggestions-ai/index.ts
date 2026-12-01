// Public-facing AI assistance. OpenAI and Supabase service credentials stay server-side.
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
const openAiKey = Deno.env.get("OPENAI_API_KEY")!;

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function openAi(path: string, body: unknown) {
  const response = await fetch("https://api.openai.com/v1/" + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + openAiKey, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload?.error?.message || "AI provider request failed");
  return payload;
}
async function embedding(input: string) {
  const result = await openAi("embeddings", { model: "text-embedding-3-small", input });
  return result.data[0].embedding as number[];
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
  if (!rows.length) return;
  const result = await openAi("embeddings", {
    model: "text-embedding-3-small",
    input: rows.map((row) => row.title + "\n" + row.description),
  });
  for (const item of result.data || []) {
    const row = rows[item.index];
    if (!row) continue;
    await fetch(supabaseUrl + "/rest/v1/policy_suggestions?id=eq." + row.id, {
      method: "PATCH",
      headers: { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ embedding: JSON.stringify(item.embedding) }),
    });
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
  const vector = await embedding(rows[0].title + "\n" + rows[0].description);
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
  if (!openAiKey || !serviceKey) return json({ error: "AI service has not been configured by the administrator yet." }, 503);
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

    const result = await openAi("responses", {
      model: "gpt-4o-mini",
      instructions: "You are a careful policy-writing assistant for a public policy and research suggestions portal in Nepal. Improve clarity and structure without inventing facts, statistics, legal provisions, budgets, or evidence. Preserve the contributor's intended meaning. Use neutral, concise, implementable language. Do not turn an uncertain claim into a fact. Return a concise policy proposal. Classify into exactly one allowed category. Do not assess political affiliation or personal characteristics.",
      input: "Original title: " + title + "\nOriginal idea: " + description,
      text: {
        format: {
          type: "json_schema",
          name: "policy_suggestion_draft",
          strict: true,
          schema: {
            type: "object",
            properties: {
              polished_title: { type: "string" },
              problem_statement: { type: "string" },
              proposed_intervention: { type: "string" },
              expected_outcomes: { type: "string" },
              polished_description: { type: "string" },
              category: { type: "string", enum: ["Policy recommendation", "Research proposal", "Data request", "Platform feedback", "Other"] }
            },
            required: ["polished_title", "problem_statement", "proposed_intervention", "expected_outcomes", "polished_description", "category"],
            additionalProperties: false
          }
        }
      },
      max_output_tokens: 900
    });
    const outputText = (result.output || []).flatMap((item: any) => item.content || []).find((item: any) => item.type === "output_text")?.text;
    if (!outputText) throw new Error("AI did not return a usable draft");
    const suggestion = JSON.parse(outputText);
    suggestion.polished_title = String(suggestion.polished_title).slice(0, 180);
    suggestion.polished_description = String(suggestion.polished_description).slice(0, 8000);
    await backfillMissingEmbeddings();
    const vector = await embedding(title + "\n" + description);
    const bestSimilarity = await findSimilar(vector);
    return json({ suggestion, similarity: { possible_duplicate: bestSimilarity >= 0.84, score: Math.round(bestSimilarity * 100) } });
  } catch (error) {
    console.error("suggestions-ai error:", error);
    return json({ error: error instanceof Error ? error.message : "AI assistance failed." }, 500);
  }
});
