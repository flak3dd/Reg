/**
 * AI Helper Module — LLM-powered intelligence for BPoint checkout automation.
 *
 * Supports multiple providers via env vars:
 *   - OpenAI:     AI_API_KEY + AI_BASE_URL=https://api.openai.com/v1 (default)
 *   - Groq:       AI_API_KEY + AI_BASE_URL=https://api.groq.com/openai/v1
 *   - Anthropic:  AI_API_KEY + AI_BASE_URL=https://api.anthropic.com/v1
 *   - Local:      AI_API_KEY=any + AI_BASE_URL=http://localhost:11434/v1
 *
 * If no key is configured, all AI calls gracefully degrade to null (caller falls back to heuristic).
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, '..');
const dataDir = path.join(rootDir, 'data');

const AI_API_KEY = process.env.AI_API_KEY || process.env.OPENAI_API_KEY || '';
const AI_BASE_URL = process.env.AI_BASE_URL || 'https://api.openai.com/v1';
const AI_MODEL = process.env.AI_MODEL || 'gpt-4o-mini';
const AI_ENABLED = process.env.AI_ENABLED !== 'false'; // enabled by default if key exists

// Card performance history for smart selection
const cardHistoryFile = path.join(dataDir, 'bpoint_card_history.json');

interface CardHistoryEntry {
  cardLast4: string;
  pageId: number;
  organisation: string;
  outcome: string;
  timestamp: string;
}

function loadCardHistory(): CardHistoryEntry[] {
  if (!fs.existsSync(cardHistoryFile)) return [];
  try {
    return JSON.parse(fs.readFileSync(cardHistoryFile, 'utf-8'));
  } catch {
    return [];
  }
}

function saveCardHistory(history: CardHistoryEntry[]) {
  try {
    fs.writeFileSync(cardHistoryFile, JSON.stringify(history, null, 2));
  } catch {}
}

export function recordCardOutcome(cardLast4: string, pageId: number, organisation: string, outcome: string) {
  const history = loadCardHistory();
  history.push({ cardLast4, pageId, organisation, outcome, timestamp: new Date().toISOString() });
  // Keep last 500 entries
  if (history.length > 500) history.splice(0, history.length - 500);
  saveCardHistory(history);
}

/**
 * Core LLM call function. Returns null if AI is not configured or call fails.
 */
async function callLLM(
  systemPrompt: string,
  userPrompt: string,
  options?: { temperature?: number; maxTokens?: number }
): Promise<string | null> {
  if (!AI_API_KEY || !AI_ENABLED) return null;

  try {
    const res = await fetch(`${AI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${AI_API_KEY}`,
      },
      body: JSON.stringify({
        model: AI_MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: options?.temperature ?? 0.1,
        max_tokens: options?.maxTokens ?? 500,
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[AI] LLM call failed: ${res.status} ${errText.slice(0, 200)}`);
      return null;
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content.trim() : null;
  } catch (e: any) {
    console.error(`[AI] LLM call error: ${e.message}`);
    return null;
  }
}

export function isAIEnabled(): boolean {
  return !!AI_API_KEY && AI_ENABLED;
}

export function getAIModel(): string {
  return AI_MODEL;
}

// ─── Field Classification ───────────────────────────────────────────────────

export interface FieldInfo {
  placeholder: string;
  name: string;
  id: string;
  type: string;
}

export interface AIClassificationResult {
  fieldKey: string;   // e.g. 'email', 'referenceNumber', 'amount', 'fullName', 'phone', 'unknown'
  value: string;      // suggested value to fill
  confidence: number; // 0-1
  reasoning: string;
}

/**
 * Use AI to classify form fields that the heuristic engine couldn't handle.
 * Returns a map of field index -> classification.
 */
export async function classifyUnknownFields(
  fields: FieldInfo[],
  pageOrganisation: string,
  knownFields: string[]
): Promise<Map<number, AIClassificationResult> | null> {
  if (fields.length === 0) return null;

  const systemPrompt = `You are an expert at analyzing payment form fields on BPoint payment pages.
Given a list of form input fields (with their HTML attributes) and context about the page,
classify each field and suggest an appropriate test value to fill.

Available field categories and their test values:
- email → john.smith@example.com
- phone → 0412345678
- amount → 2.00
- billerCode → 12345
- referenceNumber → 1234567890
- bpayReference → 9876543210
- invoiceNumber → INV001
- accountCode → ACC001
- serialNumber → SN001
- membershipNumber → MEM001
- debtorNumber → DEB001
- applicationNumber → APP001
- familyCode → FAM001
- fullName → John Smith
- firstName → John
- surname → Smith
- studentName → Jane Smith
- childName → Test Child
- customerName → John Smith
- clientName → John Smith
- address → 123 Test Street
- suburb → Sydney
- state → NSW
- postcode → 2000
- country → Australia
- organisation → Test Organisation
- hospital → Test Hospital
- reason → Test donation
- dob → 01011990
- date → 01/01/2025
- wedding → Test Wedding 01/01/2025
- plannedGivingNumber → 12345
- infringementNumber → 12345678
- registrationNumber → REG123456
- licence → LIC123456
- capacity → Spectator
- paymentOption → Card
- genericCode → 12345
- unknown → (empty string)

Respond in JSON format only:
{"classifications": [{"index": 0, "fieldKey": "email", "value": "john.smith@example.com", "confidence": 0.95, "reasoning": "Field name contains 'email'"}]}`;

  const fieldsJson = JSON.stringify(fields.map((f, i) => ({
    index: i,
    placeholder: f.placeholder,
    name: f.name,
    id: f.id,
    type: f.type,
  })));

  const userPrompt = `Page organisation: ${pageOrganisation}
Already classified fields (do not re-classify): ${knownFields.join(', ')}

Unclassified fields:
${fieldsJson}`;

  const response = await callLLM(systemPrompt, userPrompt, { temperature: 0.1, maxTokens: 800 });
  if (!response) return null;

  try {
    // Extract JSON from response (handle markdown code fences)
    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    const classifications = parsed.classifications || parsed.results || [];
    if (!Array.isArray(classifications)) return null;

    const map = new Map<number, AIClassificationResult>();
    for (const c of classifications) {
      if (typeof c.index !== 'number' || c.index < 0 || c.index >= fields.length) continue;
      map.set(c.index, {
        fieldKey: c.fieldKey || 'unknown',
        value: c.value || '',
        confidence: typeof c.confidence === 'number' ? c.confidence : 0.5,
        reasoning: c.reasoning || '',
      });
    }
    return map;
  } catch {
    return null;
  }
}

// ─── Payment Outcome Detection ──────────────────────────────────────────────

export type AIOutcome = 'SUCCESS' | 'DECLINED' | 'PROCESSING' | 'PAYMENT_SUBMITTED' | 'SUBMITTED';

export async function detectOutcomeFromText(
  pageText: string,
  finalUrl: string,
  organisation: string
): Promise<{ outcome: AIOutcome; reasoning: string } | null> {
  if (!pageText || pageText.length < 10) return null;

  const systemPrompt = `You are a payment gateway outcome classifier. Analyze the text from a BPoint payment page after a payment attempt and classify the outcome.

Categories:
- SUCCESS: Payment was approved/accepted/processed successfully
- DECLINED: Payment was declined/rejected/failed
- PROCESSING: Payment is still being processed, pending result
- PAYMENT_SUBMITTED: Payment was submitted but no clear result yet
- SUBMITTED: Form was submitted, status unclear

Respond in JSON only: {"outcome": "SUCCESS", "reasoning": "Page contains 'thank you for your payment'"}`;

  const truncatedText = pageText.slice(0, 1500);
  const userPrompt = `Organisation: ${organisation}
Final URL: ${finalUrl}
Page text:
${truncatedText}`;

  const response = await callLLM(systemPrompt, userPrompt, { temperature: 0.1, maxTokens: 200 });
  if (!response) return null;

  try {
    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    const outcome = (parsed.outcome || '').toUpperCase() as AIOutcome;
    const validOutcomes: AIOutcome[] = ['SUCCESS', 'DECLINED', 'PROCESSING', 'PAYMENT_SUBMITTED', 'SUBMITTED'];
    if (!validOutcomes.includes(outcome)) return null;
    return { outcome, reasoning: parsed.reasoning || '' };
  } catch {
    return null;
  }
}

// ─── Error Correction Suggestions ───────────────────────────────────────────

export interface AIErrorCorrection {
  correctedValues: Record<string, string>;
  reasoning: string;
  shouldRetry: boolean;
}

export async function suggestErrorCorrection(
  errorMessage: string,
  pageOrganisation: string,
  currentValues: Record<string, string>,
  fieldInfo: FieldInfo[]
): Promise<AIErrorCorrection | null> {
  const systemPrompt = `You are a payment form error correction assistant. A BPoint payment form returned a validation error.
Analyze the error message and the current field values, then suggest corrected values.

Common issues:
- Reference numbers that are too short/long or have wrong format
- Biller codes that don't match expected length
- Amount fields that need specific formatting
- Email format issues
- Required fields that were left empty

Respond in JSON only:
{"shouldRetry": true, "correctedValues": {"referenceNumber": "1234567890"}, "reasoning": "The error says reference number must be 10 digits"}`;

  const userPrompt = `Organisation: ${pageOrganisation}
Error message: ${errorMessage}

Current values:
${JSON.stringify(currentValues, null, 2)}

Available fields on page:
${JSON.stringify(fieldInfo.map(f => ({ name: f.name, id: f.id, placeholder: f.placeholder })), null, 2)}`;

  const response = await callLLM(systemPrompt, userPrompt, { temperature: 0.2, maxTokens: 400 });
  if (!response) return null;

  try {
    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    return {
      correctedValues: parsed.correctedValues || {},
      reasoning: parsed.reasoning || '',
      shouldRetry: !!parsed.shouldRetry,
    };
  } catch {
    return null;
  }
}

// ─── Smart Card Selection ───────────────────────────────────────────────────

export interface SmartCardSuggestion {
  cardIndex: number;
  reasoning: string;
}

/**
 * Analyze card history and suggest the best card to use for a given page.
 * Returns null if AI is not available or not enough history.
 */
export async function suggestBestCard(
  availableCards: { last4: string; index: number }[],
  pageId: number,
  organisation: string
): Promise<SmartCardSuggestion | null> {
  const history = loadCardHistory();

  // If we have no history, let AI decide based on card patterns
  if (history.length === 0 && availableCards.length > 0) {
    // No history — just use round-robin (caller handles this)
    return null;
  }

  if (availableCards.length <= 1) return null;

  const systemPrompt = `You are a payment card selection optimizer. Based on past card performance on BPoint payment pages, suggest the best card to use next.

Consider:
1. Cards that succeeded on similar pages (same organisation or page type)
2. Cards that recently failed should be deprioritized
3. If no clear winner, prefer the card with least recent failures

Respond in JSON only: {"cardIndex": 0, "reasoning": "Card ****4321 succeeded on 3 similar pages"}`;

  const recentHistory = history.slice(-100);
  const userPrompt = `Available cards:
${JSON.stringify(availableCards, null, 2)}

Current page: ID ${pageId}, Organisation: ${organisation}

Recent card history (last 100 attempts):
${JSON.stringify(recentHistory, null, 2)}`;

  const response = await callLLM(systemPrompt, userPrompt, { temperature: 0.2, maxTokens: 200 });
  if (!response) return null;

  try {
    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    if (typeof parsed.cardIndex !== 'number' || parsed.cardIndex < 0 || parsed.cardIndex >= availableCards.length) return null;
    return { cardIndex: parsed.cardIndex, reasoning: parsed.reasoning || '' };
  } catch {
    return null;
  }
}

// ─── Page Structure Analysis ────────────────────────────────────────────────

export interface AIPageAnalysis {
  formInIframe: boolean;
  submitButtonSelector: string;
  cardFormSelector: string;
  hasHcaptcha: boolean;
  recommendedStrategy: string;
}

/**
 * AI analyzes the page HTML structure and recommends the best automation strategy.
 */
export async function analyzePageStructure(
  pageHtml: string,
  organisation: string
): Promise<AIPageAnalysis | null> {
  if (!pageHtml || pageHtml.length < 50) return null;

  const systemPrompt = `You are a web automation expert. Analyze the HTML of a BPoint payment page and recommend the best automation strategy.

Respond in JSON only:
{
  "formInIframe": false,
  "submitButtonSelector": "#btnValidateCrn",
  "cardFormSelector": "#CardNumber",
  "hasHcaptcha": false,
  "recommendedStrategy": "Fill CRN fields, click #btnValidateCrn, wait for card form, fill card, click #submitbutton"
}`;

  const truncatedHtml = pageHtml.slice(0, 3000);
  const userPrompt = `Organisation: ${organisation}
Page HTML (truncated):
${truncatedHtml}`;

  const response = await callLLM(systemPrompt, userPrompt, { temperature: 0.1, maxTokens: 300 });
  if (!response) return null;

  try {
    const jsonMatch = response.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    return {
      formInIframe: !!parsed.formInIframe,
      submitButtonSelector: parsed.submitButtonSelector || '',
      cardFormSelector: parsed.cardFormSelector || '',
      hasHcaptcha: !!parsed.hasHcaptcha,
      recommendedStrategy: parsed.recommendedStrategy || '',
    };
  } catch {
    return null;
  }
}
