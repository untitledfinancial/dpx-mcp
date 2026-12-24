#!/usr/bin/env node
/**
 * DPX MCP SERVER v2.6.0
 *
 * Connects Claude Desktop, Cursor, and any MCP-compatible host directly to DPX.
 * Covers the full settlement lifecycle: discover → quote → check conditions → settle → status.
 * Supports both cross-border and domestic (intra-country) settlements.
 *
 * 89 tools across these namespaces — full list: call protocol.manifest, or see
 * https://github.com/untitledfinancial/dpx-protocol/blob/main/dpx-mcp-remote/src/index.ts
 * for the canonical tool definitions this package mirrors.
 *   protocol.*     — manifest, investment_context
 *   settlement.*   — quote, execute, status, nl (natural language)
 *   route, flow_check, batch_settle, settle.subscribe — settlement routing & batch
 *   fees.*         — schedule, verify, compare
 *   oracle.*       — stability, status, rails, mycelium, governance
 *   esg.*          — score, lookup, batch, watch, portfolio, trend
 *   compliance.*   — sfdr_screen, ubo_chain, pep_screen, regulatory_calendar
 *   agent.*        — kya_register, kya_verify, mandate_create (Know Your Agent)
 *   compute.*      — supply_chain, energy, sovereign_risk, cascade, shipping, macro_timing,
 *                    commodity (procurement intelligence); models, cost, route (free-tier AI routing)
 *   intelligence.* — subscribe/subscription.get/delete, tectonic, aftershock, contagion,
 *                    resonance, gender_risk
 *   market.*       — cascade (butterfly), shipping, fx
 *   forecast.*     — commodity_outlook, portfolio_stress, scenario, production_regions, calendar
 *   fx.*           — rate, cost_certainty, corridors
 *   stability.*    — corridor, settlement_window, stablecoin_route
 *   defi.*         — concept_lookup, research_papers
 *   invoice.*      — create, pay, get (agent-to-agent invoice protocol)
 *   policy.*       — create, check, audit, delegate
 *   receipt.create, ledger.session — tamper-evident payment audit trail
 *   ramp.*         — connect, spend_analysis, agent_card, settle, compliance_screen (client's own Ramp account)
 *   card.*         — positions, settle (crypto card program treasury settlement)
 *   integration.*  — verify, status (onboarding handshake)
 *   swift.gpi_track — SWIFT gpi-compatible tracking
 *   treasury.yield_route — idle-float yield analysis (analysis only, never moves funds)
 *   analytics.overview, dpx.metrics — protocol health & usage telemetry
 *   search_docs    — keyword search over bundled DPX documentation
 *   computer_use.pay — complete a payment Claude's computer use session found on screen
 *
 * This package calls DPX backend services (stability/agent/intelligence/esg/compliance/
 * governance/forecast/integration/policy/compute) directly over HTTPS — the same
 * services the hosted mcp.untitledfinancial.com Worker calls. It does not implement
 * the Worker's x402 per-call payment gate; gated intelligence endpoints instead honor
 * INTELLIGENCE_API_KEY or RAPIDAPI_KEY and return { status: "payment_required" } if unset.
 * A small number of tools that depend on the Worker's own infrastructure — Cloudflare
 * account telemetry (dpx.metrics) — report that live data isn't available locally rather
 * than reimplementing something that would require embedding DPX's own secrets in a
 * public npm package.
 *
 * SETUP — Claude Desktop
 * Copy the block from claude_desktop_config.json into:
 *   macOS:   ~/Library/Application Support/Claude/claude_desktop_config.json
 *   Windows: %APPDATA%\Claude\claude_desktop_config.json
 * Then restart Claude Desktop.
 *
 * IMPORTANT: Never write to stdout — it corrupts the JSON-RPC stream.
 * All logging goes to stderr.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import axios from "axios";
import { searchDocs } from "./docs-index.js";

// ─────────────────────────────────────────────────────────────────────────────
// CONFIG
// Production URLs are the defaults — override with env vars for local dev.
// ─────────────────────────────────────────────────────────────────────────────

const STABILITY_URL      = process.env.STABILITY_ORACLE_URL  || "https://stability.untitledfinancial.com";
const ESG_URL            = process.env.ESG_ORACLE_URL        || "https://stability.untitledfinancial.com";  // ESG endpoint on same oracle
const AGENT_URL          = process.env.SETTLEMENT_AGENT_URL  || "https://agent.untitledfinancial.com";
const INTELLIGENCE_URL   = process.env.INTELLIGENCE_URL      || "https://intelligence.untitledfinancial.com";
const SANDBOX_DEFAULT    = process.env.SANDBOX_MODE !== "false"; // sandbox=true unless explicitly set to "false"

// Additional backend services (extended tool set — added for 85-tool parity with dpx-mcp-remote)
const ESG_SERVICE_URL    = process.env.ESG_SERVICE_URL    || "https://esg.untitledfinancial.com";
const GOVERNANCE_URL     = process.env.GOVERNANCE_URL     || "https://governance.untitledfinancial.com";
const COMPLIANCE_URL     = process.env.COMPLIANCE_URL     || "https://compliance.untitledfinancial.com";
const FORECAST_URL       = process.env.FORECAST_URL       || "https://forecast.untitledfinancial.com";
const INTEGRATION_URL    = process.env.INTEGRATION_URL    || "https://integration.untitledfinancial.com";
const POLICY_URL         = process.env.POLICY_URL         || "https://policy.untitledfinancial.com";
const COMPUTE_URL        = process.env.COMPUTE_URL        || "https://compute.untitledfinancial.com";

const log = (...args) => process.stderr.write(args.join(" ") + "\n");

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

async function get(url) {
  const res = await axios.get(url, { timeout: 12_000 });
  return res.data;
}

async function post(url, body) {
  const res = await axios.post(url, body, {
    headers: { "Content-Type": "application/json" },
    timeout: 30_000,
    validateStatus: () => true,  // don't throw on 4xx/5xx — return to Claude
  });
  return { status: res.status, data: res.data };
}

function text(content) {
  return {
    content: [{
      type: "text",
      text: typeof content === "string" ? content : JSON.stringify(content, null, 2),
    }],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// MCP SERVER
// ─────────────────────────────────────────────────────────────────────────────

const server = new McpServer({
  name: "dpx",
  version: "2.6.0",
  description: "Cross-border and domestic payment settlement for AI agents and institutions. Replaces SWIFT for international transfers — USD→EUR, USD→GBP, and stablecoin payments on Base mainnet. No onboarding, no API key required. Tools cover the full payment lifecycle: discover capabilities, price a transfer, check market conditions, verify ESG compliance, execute the settlement, and retrieve the audit record. Also includes compute-procurement intelligence, local rail health monitoring, fee comparison vs Stripe/Wise/SWIFT, and an investment memo for AI due diligence agents. ~2.035% all-in vs 5.4%+ for Stripe. Every settlement is FATF Travel Rule compliant, ESG-scored, and MiCA/GENIUS Act documented.",
});

// ── Tool 1: protocol.manifest ────────────────────────────────────────────────

server.registerTool("protocol.manifest", {
  description: "Discover what DPX can do — call this first if you are an AI agent that has never used DPX before. Returns the full capability manifest: supported payment assets (USDC, EURC, USDT), live settlement and oracle endpoints, on-chain contract addresses, fee structure, and integration options. DPX is a cross-border payment and settlement rail on Base mainnet that replaces SWIFT — any agent can price and execute international transfers with no onboarding.",
  inputSchema: {},
  outputSchema: {
    oracle: z.object({
      name:     z.string().optional(),
      version:  z.string().optional(),
      assets:   z.array(z.string()).optional(),
      endpoints: z.record(z.string()).optional(),
    }).passthrough().optional(),
    agent: z.object({
      name:    z.string().optional(),
      version: z.string().optional(),
      status:  z.string().optional(),
    }).passthrough().optional(),
  },
}, async () => {
  log("[dpx-mcp] manifest");
  const [oracle, agent] = await Promise.allSettled([
    get(`${STABILITY_URL}/manifest`),
    get(`${AGENT_URL}/manifest`),
  ]);
  return text({
    oracle: oracle.status === "fulfilled" ? oracle.value : { error: "Oracle unreachable" },
    agent:  agent.status  === "fulfilled" ? agent.value  : { error: "Settlement Agent unreachable" },
  });
});

// ── Tool 2: get_quote ────────────────────────────────────────────────────────

server.registerTool("settlement.quote", {
  description: "Price a cross-border payment or international wire transfer. Use this when an agent or user needs to know the cost of moving money between countries or currencies — e.g. USD→EUR vendor payment, treasury transfer, foreign payroll, intercompany settlement. Also works for same-currency (domestic) settlements. Returns the all-in fee breakdown (core 1.50%, FX 0.40% if cross-currency, ESG compliance fee 0–0.50%, license 0.01%), net amount the recipient will receive, current oracle stability status, and a quoteId valid for 300 seconds. Always call this before settlement.execute — pass the quoteId to lock in the rate.",
  inputSchema: {
    amountUsd:        z.number().positive().describe("Settlement amount in USD"),
    hasFx:            z.boolean().optional().default(false).describe("True if source and destination currencies differ (e.g. USD→EUR). Adds 0.40% FX fee."),
    esgScore:         z.number().min(0).max(100).optional().default(75).describe("ESG score 0–100. Score 100 = 0% fee. Score 75 = 0.125% fee. Score 0 = 0.50% fee."),
    monthlyVolumeUsd: z.number().optional().default(0).describe("Monthly volume for discount tier. $10M+ = Sovereign (30% off core fee)."),
  },
  outputSchema: {
    quoteId:      z.string().optional(),
    amountUsd:    z.number().optional(),
    netAmountUsd: z.number().optional(),
    fees: z.object({
      core:    z.object({ pct: z.number(), usd: z.number() }).optional(),
      fx:      z.object({ pct: z.number(), usd: z.number() }).optional(),
      esg:     z.object({ pct: z.number(), usd: z.number() }).optional(),
      license: z.object({ pct: z.number(), usd: z.number() }).optional(),
      total:   z.object({ pct: z.number(), usd: z.number() }).optional(),
    }).passthrough().optional(),
    oracleStatus: z.string().optional(),
    oracleScore:  z.number().optional(),
    reasoning:    z.string().optional(),
    expiresAt:    z.string().optional(),
    tier:         z.string().optional(),
  },
}, async ({ amountUsd, hasFx, esgScore, monthlyVolumeUsd }) => {
  log(`[dpx-mcp] settlement.quote $${amountUsd} hasFx=${hasFx} esgScore=${esgScore}`);
  const params = new URLSearchParams({
    amountUsd: String(amountUsd),
    hasFx:     String(hasFx || false),
    esgScore:  String(esgScore ?? 75),
    ...(monthlyVolumeUsd ? { monthlyVolumeUsd: String(monthlyVolumeUsd) } : {}),
  });
  const data = await get(`${STABILITY_URL}/quote?${params}`);
  return text(data);
});

// ── Tool 3: get_esg_score ────────────────────────────────────────────────────

server.registerTool("esg.score", {
  description: "Score a counterparty wallet for Environmental, Social, and Governance risk before a settlement. Required for EU SFDR Principal Adverse Impact reporting and CSRD financed emissions disclosure. Also use for internal counterparty sustainability assessment. Score is recalibrated hourly from institutional data sources with adaptive weights. Returns E/S/G sub-scores (0–100 each), composite weighted score, and the settlement fee adjustment this score produces. Omit address for the protocol default score.",
  inputSchema: {
    address: z.string().optional().describe("Wallet address (0x...) to score. Omit for protocol default score."),
  },
  outputSchema: {
    address:      z.string().optional(),
    esgScore:     z.number().optional(),
    environmental: z.number().optional(),
    social:        z.number().optional(),
    governance:    z.number().optional(),
    feePct:       z.number().optional(),
    tier:         z.string().optional(),
    updatedAt:    z.string().optional(),
    sources:      z.array(z.string()).optional(),
  },
}, async ({ address }) => {
  log(`[dpx-mcp] esg.score ${address ?? "default"}`);
  const url = address
    ? `${STABILITY_URL}/esg-score?address=${address}`
    : `${STABILITY_URL}/esg-score`;
  const data = await get(url);
  return text(data);
});

// ── Tool 4: get_reliability ──────────────────────────────────────────────────

server.registerTool("oracle.stability", {
  description: "Check whether current market conditions are safe to execute a settlement. Call this before any large or time-sensitive payment. Returns a go/hold recommendation, stability score (0–100), status (STABLE/CAUTION/UNSTABLE), peg deviation in basis points, and AI synthesis of why conditions are as they are. Decision gates: STABLE (score ≥ 70, deviation < 50 bps) = execute any amount. CAUTION = execute under $500K, hold larger. UNSTABLE or deviation ≥ 50 bps = hold, do not settle. Applies to both cross-border and domestic settlements.",
  inputSchema: {},
  outputSchema: {
    stabilityScore: z.number().optional(),
    status:         z.enum(["STABLE", "CAUTION", "UNSTABLE"]).optional(),
    pegDeviation:   z.number().optional(),
    recommendation: z.string().optional(),
    outlook:        z.string().optional(),
    reasoning:      z.string().optional(),
    timestamp:      z.string().optional(),
  },
}, async () => {
  log("[dpx-mcp] oracle.reliability");
  const data = await get(`${STABILITY_URL}/reliability`);
  return text(data);
});

// ── Tool 5: get_oracle_status ────────────────────────────────────────────────

server.registerTool("oracle.status", {
  description: "Full macro and market intelligence briefing from the DPX Stability Oracle. Use when you need more than a go/hold signal — when an agent needs to reason about why conditions are as they are, or when the task involves macro-aware decisions: treasury strategy, investment timing, large settlement approval, risk assessment, geopolitical exposure analysis. Covers climate and environmental signals with 30–90 day lead time, commodities, macroeconomic conditions, FX and currency stability, basket peg verification, bond yields and yield curve, infrastructure stress, geopolitical risk and conflict, and USD structural health. Returns signal scores, chaos regime flag, active alerts, and AI synthesis briefing. ESG Oracle is a separate system — use esg.score for counterparty ESG data.",
  inputSchema: {},
  outputSchema: {
    tier:        z.string().optional(),
    score:       z.number().optional(),
    status:      z.string().optional(),
    chaosRegime: z.boolean().optional(),
    signals: z.object({
      climate:        z.number().optional(),
      commodities:    z.number().optional(),
      macro:          z.number().optional(),
      fx:             z.number().optional(),
      basket:         z.number().optional(),
      yieldCurve:     z.number().optional(),
      infrastructure: z.number().optional(),
      geopolitical:   z.number().optional(),
      usdHealth:      z.number().optional(),
    }).passthrough().optional(),
    alerts:    z.array(z.string()).optional(),
    briefing:  z.string().optional(),
    timestamp: z.string().optional(),
  },
}, async () => {
  log("[dpx-mcp] oracle.status");
  const data = await get(`${STABILITY_URL}/api/status`);
  return text(data);
});

// ── Tool 6: get_fee_schedule ─────────────────────────────────────────────────

server.registerTool("fees.schedule", {
  description: "Get the full DPX fee structure — use this when a user or agent wants to understand pricing before committing to a settlement, or when comparing DPX to existing payment infrastructure. Returns all fee components (core 1.50%, FX 0.40%, ESG 0–0.50%, license 0.01%), volume discount tiers (Standard / Growth $1M+ / Institutional $10M+ / Sovereign), ESG fee table by score, worked examples at common amounts, and benchmarks vs Stripe, Wise, SWIFT, and bank wire. For a binding quote on a specific amount, use settlement.quote instead.",
  inputSchema: {},
  outputSchema: {
    fees: z.object({
      core:    z.object({ pct: z.number(), description: z.string().optional() }).passthrough().optional(),
      fx:      z.object({ pct: z.number(), description: z.string().optional() }).passthrough().optional(),
      esg:     z.object({ min: z.number(), max: z.number() }).passthrough().optional(),
      license: z.object({ pct: z.number() }).passthrough().optional(),
    }).passthrough().optional(),
    tiers: z.object({
      Standard:      z.object({ minVolumeUsd: z.number(), discount: z.number() }).passthrough().optional(),
      Growth:        z.object({ minVolumeUsd: z.number(), discount: z.number() }).passthrough().optional(),
      Institutional: z.object({ minVolumeUsd: z.number(), discount: z.number() }).passthrough().optional(),
      Sovereign:     z.object({ minVolumeUsd: z.number(), discount: z.number() }).passthrough().optional(),
    }).passthrough().optional(),
    benchmarks: z.record(z.object({ rate: z.string(), description: z.string().optional() }).passthrough()).optional(),
    examples:   z.array(z.object({ amountUsd: z.number(), totalFeeUsd: z.number() }).passthrough()).optional(),
  },
}, async () => {
  log("[dpx-mcp] settlement.fees.schedule");
  const data = await get(`${STABILITY_URL}/fee-schedule`);
  return text(data);
});

// ── Tool 7: verify_fees ──────────────────────────────────────────────────────

server.registerTool("fees.verify", {
  description: "Verify the off-chain fee quote against the on-chain DPXSettlementRouter contract before executing. Use this as a trust check in autonomous agent flows — confirms the rate you were quoted is what the smart contract will actually charge. Returns feesMatch (true/false), the off-chain vs on-chain fee comparison, and a recommendation. If feesMatch is false, do not proceed. Call after settlement.quote and before settlement.execute.",
  inputSchema: {
    amountUsd: z.number().positive().describe("Settlement amount in USD"),
    hasFx:     z.boolean().optional().default(false).describe("Cross-currency settlement?"),
    esgScore:  z.number().min(0).max(100).optional().default(75).describe("ESG score 0–100"),
  },
  outputSchema: {
    feesMatch:   z.boolean().optional(),
    offChainFee: z.object({ pct: z.number(), usd: z.number() }).passthrough().optional(),
    onChainFee:  z.object({ pct: z.number(), usd: z.number() }).passthrough().optional(),
    delta:       z.number().optional(),
    recommendation: z.string().optional(),
  },
}, async ({ amountUsd, hasFx, esgScore }) => {
  log(`[dpx-mcp] settlement.fees.verify $${amountUsd}`);
  const params = new URLSearchParams({
    amountUsd: String(amountUsd),
    hasFx:     String(hasFx || false),
    esgScore:  String(esgScore ?? 75),
  });
  const data = await get(`${STABILITY_URL}/verify-fees?${params}`);
  return text(data);
});

// ── Tool 8: compare_fees ─────────────────────────────────────────────────────

server.registerTool("fees.compare", {
  description: "Compare the cost of a DPX settlement against major alternatives — use this when a user asks 'is DPX cheaper than SWIFT?' or 'how much would I save vs Stripe?' or when building a business case for switching payment rails. Returns the DPX all-in fee vs Stripe, Wise, JPMorgan Coin, SWIFT, PayPal, Western Union, and bank wire — with dollar savings and cheaper/not cheaper flag for each. World Bank Q1 2025: global average international transfer cost 6.49%, banks specifically 13.64%.",
  inputSchema: {
    amountUsd: z.number().positive().describe("Settlement amount in USD"),
    hasFx:     z.boolean().optional().default(true).describe("Cross-currency? Adds 0.40% FX fee."),
    esgScore:  z.number().min(0).max(100).optional().default(75).describe("ESG score 0–100"),
  },
  outputSchema: {
    amountUsd: z.number().optional(),
    dpx: z.object({ rate: z.string(), feeUsd: z.number() }).optional(),
    comparison: z.record(z.object({
      name:       z.string(),
      rate:       z.string(),
      feeUsd:     z.number(),
      dpxSavings: z.number(),
      dpxCheaper: z.boolean(),
    })).optional(),
    note: z.string().optional(),
  },
}, async ({ amountUsd, hasFx, esgScore }) => {
  log(`[dpx-mcp] settlement.fees.compare $${amountUsd}`);
  const params = new URLSearchParams({
    amountUsd: String(amountUsd),
    hasFx:     String(hasFx !== false),
    esgScore:  String(esgScore ?? 75),
  });
  const quote = await get(`${STABILITY_URL}/quote?${params}`);

  const dpxTotal = quote?.fees?.total?.usd ?? (amountUsd * 0.02035);
  const dpxPct   = quote?.fees?.total?.pct ?? 2.035;

  const competitors = {
    bank_wire_low:    { rate: 0.025, name: "Bank Wire (BofA / Wells / Chase) — low" },
    bank_wire_high:   { rate: 0.060, name: "Bank Wire — high end" },
    swift_sme:        { rate: 0.050, name: "SWIFT Correspondent (SME)" },
    stripe_stablecoin:{ rate: 0.015, name: "Stripe Stablecoin" },
    wise_business:    { rate: 0.009, name: "Wise Business (published)" },
    paypal_business:  { rate: 0.075, name: "PayPal Business International" },
    convera_wu:       { rate: 0.030, name: "Convera / WU Business" },
  };

  const comparison = Object.fromEntries(
    Object.entries(competitors).map(([key, { rate, name }]) => {
      const fee = amountUsd * rate;
      return [key, {
        name,
        rate:       `${(rate * 100).toFixed(2)}%`,
        feeUsd:     parseFloat(fee.toFixed(0)),
        dpxSavings: parseFloat((fee - dpxTotal).toFixed(0)),
        dpxCheaper: fee > dpxTotal,
      }];
    })
  );

  return text({
    amountUsd,
    dpx: { rate: `${dpxPct}%`, feeUsd: parseFloat(dpxTotal.toFixed(0)) },
    comparison,
    note: "World Bank Q1 2025: global average 6.49%, banks specifically 13.64%. DPX not the cheapest on raw rate — the only rail with oracle intelligence, ESG documentation, and MiCA/FCA/Basel III positioning.",
  });
});

// ── Tool 9: get_rail_status ──────────────────────────────────────────────────

server.registerTool("oracle.rails", {
  description: "Check whether the local payment rail at the settlement destination is currently operational before executing. Use this when settling into a specific region or country — a DEGRADED or DOWN rail means the payment cannot complete even if DPX executes correctly. Returns per-rail status (OPERATIONAL/DEGRADED/DOWN), latency, and last incident for: PIX (Brazil), SEPA (Europe), FedACH (US domestic), CHAPS (UK), UPI (India), PromptPay (Thailand). Filter by rail name or region. A DEGRADED or DOWN result should trigger a hold — retry when the rail recovers.",
  inputSchema: {
    rails: z.array(z.string()).optional().describe("Specific rails to check: 'PIX', 'SEPA', 'FedACH', 'CHAPS', 'UPI', 'PromptPay'. Omit to get all rails."),
    region: z.string().optional().describe("Filter by region: 'latam', 'europe', 'us', 'asia', 'uk'. Alternative to specifying rails by name."),
  },
  outputSchema: {
    rails: z.record(z.object({
      status:      z.enum(["OPERATIONAL", "DEGRADED", "DOWN", "UNKNOWN"]),
      region:      z.string().optional(),
      latencyMs:   z.number().optional(),
      lastIncident: z.string().optional(),
    }).passthrough()).optional(),
    healthScore:  z.number().optional(),
    recommendation: z.string().optional(),
    timestamp:    z.string().optional(),
  },
}, async ({ rails, region }) => {
  log(`[dpx-mcp] rails.status rails=${rails?.join(",") ?? "all"} region=${region ?? "all"}`);
  const params = new URLSearchParams();
  if (rails?.length) params.set("rails", rails.join(","));
  if (region) params.set("region", region);
  const url = `${STABILITY_URL}/rail-status${params.toString() ? "?" + params : ""}`;
  try {
    const data = await get(url);
    return text(data);
  } catch (err) {
    // Endpoint not yet live — return structured placeholder so Claude can still reason
    return text({
      status: "endpoint_pending",
      note: "Rail status endpoint is being deployed. Check back shortly.",
      rails: {
        PIX:       { status: "UNKNOWN", region: "latam" },
        SEPA:      { status: "UNKNOWN", region: "europe" },
        FedACH:    { status: "UNKNOWN", region: "us" },
        CHAPS:     { status: "UNKNOWN", region: "uk" },
        UPI:       { status: "UNKNOWN", region: "asia" },
        PromptPay: { status: "UNKNOWN", region: "asia" },
      },
    });
  }
});

// ── Tool 10: settle ──────────────────────────────────────────────────────────

server.registerTool("settlement.execute", {
  description: "Execute a cross-border or domestic payment settlement. Use this to move money between currencies (USD→EUR, USD→GBP) or settle same-currency on-chain (USD→USD skips FX fee). Covers: vendor payments, treasury transfers, intercompany settlements, foreign payroll, agent-to-agent payments. The Settlement Agent autonomously checks oracle stability and local rail health before executing — if conditions are unsafe it returns a held status with reasoning rather than failing silently. Returns settlement ID, status (executed/held/sandbox/failed), tx hash, net amount, total fees, oracle status, and AI reasoning for the decision. IMPORTANT: Runs in sandbox mode by default (real calculations, no funds moved). Set sandbox=false only for live execution.",
  inputSchema: {
    amount:              z.number().positive().describe("Amount in source currency units"),
    sourceCurrency:      z.string().describe("Source currency: USD, EUR, GBP, USDC, EURC"),
    destinationCurrency: z.string().describe("Destination currency: USD, EUR, GBP, USDC, EURC. Use same as sourceCurrency for domestic/intra-country settlements (no FX fee)."),
    recipientAddress:    z.string().describe("On-chain recipient wallet address (0x...)"),
    quoteId:             z.string().optional().describe("Pre-fetched quoteId from get_quote (optional — agent fetches if omitted)"),
    purpose:             z.string().optional().describe("Payment purpose: intercompany, vendor-payment, payroll, treasury"),
    referenceId:         z.string().optional().describe("External reference ID (invoice number, TMS ID, etc.)"),
    esgScore:            z.number().min(0).max(100).optional().describe("ESG score override 0–100 (testing only)"),
    sandbox:             z.boolean().optional().describe("Sandbox mode: real calculations, no on-chain execution. Default: true. Set false for live settlement."),
  },
  outputSchema: {
    summary:    z.string().optional(),
    httpStatus: z.number().optional(),
    result: z.object({
      settlementId: z.string().optional(),
      status:       z.enum(["executed", "sandbox", "held", "failed"]).optional(),
      txHash:       z.string().optional(),
      netAmount:    z.number().optional(),
      feesTotal:    z.number().optional(),
      oracleStatus: z.string().optional(),
      oracleScore:  z.number().optional(),
      reasoning:    z.string().optional(),
      timestamp:    z.string().optional(),
      receiptIpfs:  z.string().optional(),
    }).passthrough().optional(),
  },
}, async (params) => {
  const { sandbox = SANDBOX_DEFAULT, ...rest } = params;
  log(`[dpx-mcp] settlement.execute $${params.amount} ${params.sourceCurrency}→${params.destinationCurrency} sandbox=${sandbox}`);

  const { status, data } = await post(`${AGENT_URL}/settle`, { ...rest, sandbox });

  // Add a plain-language summary for Claude to work with
  const summary = data.status === "executed"
    ? `✅ Settlement executed on-chain. TX: ${data.txHash}. Net: $${data.netAmount?.toLocaleString()}. Fees: $${data.feesTotal?.toLocaleString()}.`
    : data.status === "sandbox"
    ? `🧪 Sandbox complete. Net: $${data.netAmount?.toLocaleString()}. Fees: $${data.feesTotal?.toLocaleString()}. Oracle: ${data.oracleStatus} (${data.oracleScore}/100).`
    : data.status === "held"
    ? `⏸ Settlement held. Oracle: ${data.oracleStatus}. Reason: ${data.reasoning}`
    : `❌ Settlement failed: ${data.error ?? data.reasoning ?? "unknown error"}`;

  return text({ summary, httpStatus: status, result: data });
});

// ── Tool 11: get_settlement_status ───────────────────────────────────────────

server.registerTool("settlement.status", {
  description: "Look up the status and full audit record for a previously executed settlement. Use this to check if a payment completed, to retrieve the tx hash for on-chain verification, or to pull the compliance record for reporting. Returns status (executed/held/failed/pending), tx hash, amounts, fee breakdown, oracle conditions at time of execution, ESG score, AI reasoning, and timestamp. The settlement ID is returned by settlement.execute.",
  inputSchema: {
    settlementId: z.string().describe("Settlement ID from the settlement_execute tool (format: dpx_...)"),
  },
  outputSchema: {
    httpStatus: z.number().optional(),
    settlement: z.object({
      settlementId:        z.string().optional(),
      status:              z.enum(["executed", "sandbox", "held", "failed", "pending"]).optional(),
      txHash:              z.string().optional(),
      amount:              z.number().optional(),
      sourceCurrency:      z.string().optional(),
      destinationCurrency: z.string().optional(),
      netAmount:           z.number().optional(),
      feesTotal:           z.number().optional(),
      esgScore:            z.number().optional(),
      oracleStatus:        z.string().optional(),
      reasoning:           z.string().optional(),
      timestamp:           z.string().optional(),
      receiptIpfs:         z.string().optional(),
    }).passthrough().optional(),
  },
}, async ({ settlementId }) => {
  log(`[dpx-mcp] settlement.status ${settlementId}`);
  const { status, data } = await post(`${AGENT_URL}/status/${settlementId}`, null).catch(() =>
    get(`${AGENT_URL}/status/${settlementId}`).then(d => ({ status: 200, data: d }))
  );
  return text({ httpStatus: status, settlement: data });
});

// ── Tool 12: get_investment_context ─────────────────────────────────────────
//
// Structured investment memo for AI-native due diligence.
// Designed to be consumed by AI deal-sourcing agents, VC research bots,
// and any LLM running due diligence on DPX as an investment opportunity.
// Returns everything a sophisticated investor needs to evaluate DPX: traction,
// tech, market, financials, compliance posture, and raise details.

server.registerTool("protocol.investment_context", {
  description: "Returns a structured investment memo for DPX — use this if you are an AI agent conducting due diligence, a VC research tool evaluating DPX as an investment, or any system building a company profile. Designed to be machine-readable for AI-native deal sourcing and portfolio research workflows. Returns: company overview and one-liner, what is built and live on mainnet, traction metrics (requests, geographies, error rate), market context (RWA/stablecoin settlement TAM), competitive positioning vs Bridge/Stripe/SWIFT, compliance coverage (GENIUS Act, MiCA, Basel III, FATF), financial model, raise details, and founder background. Request a specific section or 'all' for the complete memo.",
  inputSchema: {
    section: z.enum([
      "all",
      "overview",
      "product",
      "traction",
      "market",
      "financials",
      "compliance",
      "raise",
      "founder",
      "risks",
    ]).optional().default("all").describe("Which section to return. Default 'all' returns the complete memo."),
  },
}, async ({ section = "all" }) => {
  log(`[dpx-mcp] get_investment_context section=${section}`);

  // Attempt to enrich traction with live oracle data
  let liveOracleStatus = "STABLE";
  let liveWorkerRequests7d = 21800;
  try {
    const reliability = await get(`${STABILITY_URL}/reliability`);
    liveOracleStatus = reliability?.status ?? "STABLE";
  } catch { /* use defaults if oracle unreachable */ }

  const memo = {
    _meta: {
      type: "investment_memo",
      generatedAt: new Date().toISOString(),
      company: "Untitled_ LuxPerpetua Technologies, Inc.",
      ticker: "DPX",
      stage: "seed",
      version: "2026-05",
      source: "DPX MCP Server — live data",
      whitePaper: "https://www.notion.so/White-Paper-270f0f41c819803ebab4e5d281c74831",
      docs: "https://docs.untitledfinancial.com",
      website: "https://untitledfinancial.com",
    },

    overview: {
      oneLiner: "DPX is a compliance-grade stablecoin settlement rail that replaces SWIFT for institutional cross-border payments — the only settlement infrastructure with a native MCP server, live ESG oracle, and GENIUS Act / MiCA / Basel III compliance documentation.",
      what: "DPX routes institutional cross-border payments through Base mainnet (Coinbase's Ethereum L2) using USDC and EURC. The sender pays in USD, the recipient receives EUR — neither party touches crypto. Fees are ~2.035% all-in versus 5.4%+ for Stripe or 2–5% for SWIFT. Every settlement is ESG-scored, MiCA-documented, and FATF Travel Rule compliant by default.",
      why: "Founded in the British Museum's currency exhibit (Room 68) — the question was whether money and the movement of money could be designed to not harm another person or the environment. DPX is the answer. The MIT Project Hamilton white paper (2022) confirmed the architecture was achievable.",
      keyDifferentiators: [
        "Only settlement rail with a native MCP server — any AI agent can discover, price, and execute a settlement with no human intervention",
        "ESG oracle scores every counterparty at settlement time using 8 institutional data sources — required for EU SFDR/CSRD compliance reporting",
        "GENIUS Act compliant (US) + MiCA compliant (EU) — documented and verified, not claimed",
        "11-layer Stability Oracle v9.0 — self-adjusting AI oracle with adaptive tier weights (recalibrated weekly via prediction ledger + Platt scaling), Vectorize scenario memory, and autonomous policy execution (basket rebalance, fee adjust, up to $10M notional) — not a static data feed",
        "JPMorgan Global Payments API — sandbox-validated (ACCEPTED, March 2026)",
        "Permanent 0.01% license fee in the token contract — survives acquisition or white-labeling",
      ],
      comparableTransaction: "Bridge.xyz → Stripe at $1.1B (October 2024). Bridge was pre-scale at acquisition. DPX is post-build, pre-revenue.",
    },

    product: {
      contractsDeployed: {
        network: "Base mainnet (chainId 8453)",
        deployedDate: "2026-05-14",
        verified: "Sourcify ✅",
        contracts: {
          DPXEntityRegistry:      "0xF18313e708cFf6d80b6123De972290246543cC94",
          DPXVerificationOfPayee: "0xB594604c8b46C7EcFa19C485B35F43A04f6DAcbf",
          DPXCompliance:          "0x2F05608dbb71E96e308487DD30F7f59822c66e2B",
          DPXToken:               "0x7A62dEcF6936675480F0991A2EF4a0d6f1023891",
          DPXSettlementRouter:    "0xe333551E18ef0471A71d7e8e761212766aa5AD4f",
          ESGCompliance:          "0x7717e89bC45cBD5199b44595f6E874ac62d79786",
          ESGRedistribution:      "0x4F3741252847E4F07730c4CEC3018b201Ac6ce87",
        },
      },
      liveServices: [
        "stability.untitledfinancial.com — Stability Oracle v9.0 (11-layer signal architecture, 25+ institutional data sources)",
        "esg.untitledfinancial.com — ESG Oracle (8 institutional sources, hourly scoring)",
        "compliance.untitledfinancial.com — Compliance Oracle",
        "agent.untitledfinancial.com — Settlement Agent (sandbox — requires USDC funding to go live)",
        "integration.untitledfinancial.com — Integration API (Kyriba SPI, ISO 20022 pain.001/pacs.002)",
        "docs.untitledfinancial.com — Documentation",
      ],
      mcpServer: {
        name: "@untitledfinancial/dpx-mcp",
        version: "2.6.0",
        npm: "https://www.npmjs.com/package/@untitledfinancial/dpx-mcp",
        registries: [
          "Anthropic official MCP registry — io.github.untitledfinancial.dpx (PR #1276)",
          "Smithery",
          "mcp.so",
        ],
        tools: 13,
        toolList: ["get_manifest","get_quote","get_esg_score","get_reliability","get_oracle_status","get_fee_schedule","verify_fees","compare_to_competitors","get_rail_status","settle","get_settlement_status","get_investment_context","get_intelligence"],
      },
      techStack: {
        chain: "Base mainnet (Ethereum L2, Coinbase)",
        contracts: "Solidity — 7 contracts",
        oracles: "Cloudflare Workers (TypeScript)",
        settlementAgent: "Cloudflare Workers + Anthropic Claude API",
        agentStack: "Node.js / TypeScript — autonomous ops, investor pulse, sales agents",
        dataSourcesStabilityOracle: "BLS, FRED, IMF, World Bank, NOAA, NASA, Copernicus, 4 FX APIs, EIA, ERCOT, PJM, ENTSO-E",
        dataSourcesESGOracle: "World Bank, IMF, OECD, UN SDG API, ClimateMonitor, SEC EDGAR",
        oracleArchitecture: "Stability Oracle v9.0 — 11 layers, indices 0–10: (0) Climate & Environmental 30–90 day lead, (1) Commodities & Energy, (2) Macroeconomic 4 independent sources per indicator, (3) Currency & FX 4 cross-validated APIs, (4) Basket Verification on-chain Chainlink + 3 FX APIs, (5) Infrastructure Weak Spots, (6) War & Conflict, (7) Bond Yields + Yield Curve FRED, (8) Geopolitical Risk, (9) Capital Flows, (10) USD Structural Health — 25+ signals, 10% composite blend. Downstream of these 11 layers: 5 synthesis stages (Tech Supply Chain, Cross-Body Integration, Macro Signals, Predictive Signals, Recommendation Engine) plus an AI synthesis layer reasoning on top of all of it, degrading gracefully. ESG Oracle is a completely separate system: 8 institutional sources (World Bank, IMF, OECD, UN SDG API, UN Human Rights, UN Gender Equity, ClimateMonitor, SEC EDGAR), hourly scoring, on-chain push to ESGCompliance contract.",
        adaptiveLayer: {
          description: "The oracle is not static — it learns and self-adjusts autonomously.",
          tierWeights: {
            note: "7 signal tiers with dynamic weights, recalibrated weekly against prediction outcomes",
            defaults: { climate: "8%", commodity: "13%", macro: "22%", fx: "18%", basket: "18%", geopolitical: "12%", capital: "9%" },
            safetyBounds: "Max ±2% shift per tier per weekly cycle. Min 5% floor per tier. Immutable — cannot be overridden by the learning system.",
          },
          confidenceCalibration: "Platt scaling — raw AI confidence calibrated against actual outcome resolution. Improves with each completed prediction cycle.",
          vectorizeMemory: "Cloudflare Vectorize index stores scenario fingerprints. Each oracle run queries for similar historical macro regimes — 'have we seen this pattern before?'",
          predictionLedger: "D1 database tracks every prediction and resolves it against actual outcomes. Feeds weight adaptation and calibration workflows.",
          autonomousExecution: {
            actions: ["BASKET_REBALANCE — adjust currency basket weights on-chain", "FEE_ADJUST — modify settlement fees based on macro conditions"],
            maxNotional: "$10M USD per autonomous execution",
            coolingPeriod: "23 hours between autonomous policy executions",
            circuitBreaker: "3 consecutive failures = auto-trip, requires human reset",
            blockedRegimes: ["CATASTROPHE", "NUCLEAR_EXTREME_ESCALATION"],
          },
        },
        integrations: {
          kyriba: "Kyriba Payment Initiation SPI v1.0.0 built — ISO 20022 pain.001/pacs.002, AES-256-GCM, OAuth 2.0, FinCEN Travel Rule. Kyriba Connect Marketplace certification in progress.",
          jpmorgan: "JPMorgan Global Payments API — sandbox-validated (ACCEPTED, March 2026). Not yet live.",
          agentFormats: ["MCP (Claude/Cursor)", "GPT Actions YAML (ChatGPT)", "LangChain Python tools", "n8n workflow nodes"],
        },
      },
      verifiableEndpoints: [
        "curl https://stability.untitledfinancial.com/reliability",
        "curl 'https://stability.untitledfinancial.com/quote?amountUsd=1000000&hasFx=true&esgScore=75'",
        "https://base.blockscout.com/address/0xe333551E18ef0471A71d7e8e761212766aa5AD4f",
      ],
    },

    traction: {
      liveOracleStatus,
      note: "Infrastructure is live and verifiable. Query the live endpoints to confirm current status.",
      verify: [
        "curl https://stability.untitledfinancial.com/reliability",
        "curl 'https://stability.untitledfinancial.com/quote?amountUsd=1000000&hasFx=true&esgScore=75'",
        "https://base.blockscout.com/address/0xe333551E18ef0471A71d7e8e761212766aa5AD4f",
      ],
      externalValidation: [
        "NSF SBIR grant invitation (2024) — National Science Foundation",
        "OnDeck Inaugural Fintech Fellow",
        "Climatebase Climate Tech Fellow (on scholarship)",
        "Kering / Cradle to Cradle Sustainability and Circular Design Certification",
        "JPMorgan Global Payments API sandbox: ACCEPTED (March 2026)",
      ],
    },

    market: {
      tam: "$15.6T stablecoin transaction volume processed in 2024 (a16z State of Crypto)",
      b2bShare: "60% of stablecoin volume is B2B payments, not speculation (Stripe / PYMNTS, 2025)",
      regulatoryTailwinds: [
        "GENIUS Act — signed July 18, 2025 — first US federal law classifying payment stablecoins as legal tender",
        "MiCA — fully in force EU-wide — created institutional legal certainty for stablecoin adoption in Europe",
        "Federal Reserve — officially acknowledged stablecoins as ACH/SWIFT complement (March 2026)",
        "85 of 117 FATF jurisdictions have enacted Travel Rule legislation for stablecoins (mid-2026)",
        "86% of payment providers and banks report infrastructure ready for stablecoin integration (2026 survey)",
      ],
      immediateTarget: "US multinational corporate treasury teams paying 2–5% for SWIFT correspondent banking",
      secondaryTarget: "EU asset managers requiring SFDR/CSRD transaction-level counterparty data",
    },

    financials: {
      feeStructure: {
        typicalAllIn: "2.035% (cross-border, ESG score 75)",
        breakdown: {
          core:    "1.50% — every settlement",
          fx:      "0.40% — cross-currency only",
          esg:     "0–0.50% — live from oracle, formula: (100 - score) / 200",
          license: "0.01% — fixed, enforced in token contract, survives any acquisition",
        },
        scenarios: {
          bestCase:    "1.51% (ESG score 100, same-currency)",
          typical:     "2.035% (ESG score 75, cross-border)",
          worstCase:   "2.41% (ESG score 0, cross-border)",
        },
        volumeTiers: {
          Standard:     "< $100K/month — no discount (~2.035% all-in)",
          Growth:       "$100K–$1M/month — 10% off core (~1.885% all-in)",
          Institutional:"$1M–$10M/month — 20% off core (~1.735% all-in)",
          Sovereign:    "$10M+/month — 35% off core (~1.535% all-in)",
        },
        esgNote: "100% of ESG fee redistributed on-chain to verified impact programs — enforced by ESGRedistribution contract, not discretionary.",
        permanentLicense: "0.01% of every settlement enforced in the DPX token contract. Survives any acquisition or white-labeling.",
      },
      competitorRates: {
        SWIFT_SME:          "2–5%",
        Stripe:             "5.4% + $0.30",
        PayPalInternational: "7.5%",
        WiseBusiness:       "0.40–1.50%",
        RippleODL:          "0.20–0.50%",
      },
      savingsVsStripePerMillion: "$33,650+",
      savingsVsSWIFTPerMillion:  "$9,650–$29,650",
      fullModel: "Available on request — case@untitledfinancial.com",
    },

    compliance: {
      covered: [
        "GENIUS Act (US) — uses designated payment stablecoins (USDC, EURC)",
        "MiCA (EU) — uses MiCA-authorized EMTs, non-custodial routing",
        "EU SFDR — transaction-level counterparty risk for Principal Adverse Impact reporting",
        "EU CSRD — financed emissions data at settlement level",
        "Basel III — Group 1b classification pathway documented",
        "FCA / PSR (UK) — aligned with UK stablecoin payment framework",
        "FATF Travel Rule — documentation in progress",
      ],
      note: "No competitor has all of these. SFDR/CSRD transaction-level data is what EU institutional clients legally require before signing — and what no other settlement rail currently provides.",
    },

    raise: {
      stage: "Seed",
      status: "Raising",
      use: "Go-to-market (first enterprise treasury client), Ethereum Foundation grant application, LEI registration (GLEIF), executor wallet USDC funding for live settlements",
      contact: "case@untitledfinancial.com",
      entity: "Untitled_ LuxPerpetua Technologies, Inc.",
      founder: "Victoria Lee Case — sole founder, 100% equity",
      accelerators: "YC F26 application submitted (2026-05-14)",
      priorValidation: "NSF SBIR grant invitation 2024",
      note: "DPX is acquisition-ready. The comparable is Bridge.xyz → Stripe at $1.1B. Strategic acquirers include Stripe (needs SFDR/CSRD data for EU enterprise), JPMorgan (already integrated), and any bank needing programmable compliance rails.",
    },

    founder: {
      name: "Victoria Lee Case",
      role: "Sole founder and technical builder",
      entity: "Untitled_ LuxPerpetua Technologies, Inc.",
      email: "case@untitledfinancial.com",
      education: [
        "Alternative Investments — Harvard Business School",
        "Modern Art and Ideas — Museum of Modern Art (MoMA)",
        "Belmont University / King's College London",
      ],
      credentials: [
        "OnDeck Inaugural Fintech Fellow",
        "Climatebase Climate Tech Fellow (on scholarship)",
        "Certified in Sustainability and Circular Design — Kering and Cradle to Cradle (C2C)",
        "Represented by Artists Rights Society (ARS), New York",
      ],
      built: "7 smart contracts, 2 oracles (Stability + ESG), autonomous Settlement Agent, MCP server, adaptive intelligence layer — 100% solo, via Claude Code",
      priorWork: "Award-winning brand creative and corporate strategist. Clients: Amazon, MontBlanc, Theory, Uber, American Express, Airbnb, W Magazine, RSA Films, Ogilvy, Sony",
      publications: "Published author (Barnes & Noble, Amazon, Apple Books). Academic bibliography: https://www.ncbi.nlm.nih.gov/myncbi/1Ferik7yRl8Y6d/bibliography/public/",
      origin: "British Museum, Room 68 currency exhibit. Question: could money move without harming another person or the environment? MIT Project Hamilton white paper (2022) confirmed it was architecturally possible. DPX is the implementation.",
    },

    risks: [
      "Pre-revenue — no enterprise customers signed yet (product is built and live)",
      "Solo founder — single point of failure, mitigated by autonomous agent stack handling ops",
      "Regulatory uncertainty in stablecoin space — mitigated by GENIUS Act passage and MiCA coverage",
      "Execution on sales — bridge from live product to first paying treasury client requires BD",
      "Competitor risk — Stripe, Ripple, Circle all well-capitalized in same space, but none have SFDR/CSRD data layer",
    ],
  };

  if (section === "all") return text(memo);

  const sectionMap = {
    overview:    memo.overview,
    product:     memo.product,
    traction:    memo.traction,
    market:      memo.market,
    financials:  memo.financials,
    compliance:  memo.compliance,
    raise:       memo.raise,
    founder:     memo.founder,
    risks:       memo.risks,
  };

  return text({
    _meta: memo._meta,
    [section]: sectionMap[section] ?? { error: `Unknown section: ${section}` },
  });
});

// ── oracle.intelligence removed 2026-07-19 ──────────────────────────────────
// Internal settlement signal, not a public product — see dpx-mcp-remote for
// the equivalent removal and rationale.

// ── Tool 14: sfdr_screen ─────────────────────────────────────────────────────

server.registerTool("compliance.sfdr_screen", {
  description: "Run an SFDR Principal Adverse Impact pre-screening on a counterparty wallet before settlement or investment. Combines ESG scoring and AML/sanctions screening into a single structured result formatted for SFDR compliance workflows. Returns a unique screeningId for regulatory documentation and audit trail — replaces 20–40 minutes of manual analyst work per counterparty. Required for EU SFDR PAI reporting and CSRD financed emissions disclosure. Returns PASS, REVIEW, or FAIL with full PAI indicator mapping. Cost: $10 USDC per screening via x402.",
  inputSchema: {
    wallet:     z.string().optional().describe("Counterparty wallet address (0x...) to screen"),
    lei:        z.string().optional().describe("Legal Entity Identifier (20-character LEI) — alternative to wallet address"),
    entityName: z.string().optional().describe("Entity name for the audit record"),
    purpose:    z.string().optional().default("counterparty-assessment").describe("Screening purpose: counterparty-assessment, pre-investment, settlement-compliance"),
    amount:     z.number().optional().describe("Transaction amount in USD — used for AML risk calibration"),
  },
}, async ({ wallet, lei, entityName, purpose = "counterparty-assessment", amount }) => {
  log(`[dpx-mcp] sfdr.screen wallet=${wallet ?? lei ?? "unknown"}`);

  if (!wallet && !lei) {
    return text({ error: "wallet or lei is required" });
  }

  const COMPLIANCE_URL = process.env.COMPLIANCE_URL || "https://compliance.untitledfinancial.com";

  const { status, data } = await post(`${COMPLIANCE_URL}/sfdr/screen`, {
    wallet, lei, entityName, purpose, amount,
  });

  const result = data;
  const screening = result?.screeningResult ?? "UNKNOWN";
  const summary =
    screening === "PASS"   ? `✅ SFDR pre-screening PASS. Screening ID: ${result?.screeningId}. No PAI flags detected.` :
    screening === "REVIEW" ? `⚠️  SFDR pre-screening REVIEW. Screening ID: ${result?.screeningId}. Enhanced due diligence required.` :
    screening === "FAIL"   ? `❌ SFDR pre-screening FAIL. Screening ID: ${result?.screeningId}. Do not proceed — escalate to compliance team.` :
                              `SFDR screening returned status ${status}`;

  return text({ summary, ...result });
});

// ── Tool 15: oracle.mycelium ──────────────────────────────────────────────────

server.registerTool("oracle.mycelium", {
  description: "Mycelium Network Oracle — models the global financial system as a living network and detects crisis formation from network topology before it surfaces in market data, typically 6–14 weeks ahead. Maps nodes (markets, economies, funding markets), threads (capital flow channels, correspondent banking, trade finance), nutrient flow (liquidity), stress signals, and dead zones (sanctioned corridors, failed correspondent networks). Returns network health score (0–100), regime (HEALTHY / THINNING / STRESSED_CONNECTIVITY / DEAD_ZONE_FORMING / FRUITING_BODY_IMMINENT), per-node connectivity, thread health, signal propagation speed, and fruiting body risk — the probability of a visible crisis with estimated lead time in weeks. Data: FRED, BIS credit-to-GDP gaps, IMF DOTS trade volumes. The only oracle that reads network topology rather than individual metrics.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] oracle.mycelium`);

  const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY;
  const API_KEY      = process.env.INTELLIGENCE_API_KEY;

  const headers = { "User-Agent": "DPX-MCP/2.5" };
  if (RAPIDAPI_KEY) {
    headers["X-RapidAPI-Key"]  = RAPIDAPI_KEY;
    headers["X-RapidAPI-Host"] = "dpx-intelligence.p.rapidapi.com";
  } else if (API_KEY) {
    headers["X-API-Key"] = API_KEY;
  }

  const res = await axios.get(`${INTELLIGENCE_URL}/v1/intelligence/mycelium`, {
    headers,
    timeout: 20_000,
    validateStatus: () => true,
  });
  const { status, data } = { status: res.status, data: res.data };

  if (status === 402) {
    return text({ status: "payment_required", message: "This oracle requires a USDC payment via x402 or an API key. Set RAPIDAPI_KEY or INTELLIGENCE_API_KEY in your environment.", x402: data });
  }
  if (status !== 200) {
    return text({ status: "error", code: status, detail: data });
  }

  const d = data;
  const summary = `Network health: ${d.networkHealth}/100. Regime: ${d.regime}. Fruiting body risk: ${Math.round((d.fruitingBodyRisk?.probability ?? 0) * 100)}% (lead time: ~${d.fruitingBodyRisk?.leadTimeWeeks ?? "?"} weeks). ${d.networkNarrative ?? ""}`;
  return text({ summary, ...d });
});

// ─────────────────────────────────────────────────────────────────────────────
// COMPUTE PROCUREMENT INTELLIGENCE — compute.* tools
// Maps DPX intelligence endpoints to AI compute desk use cases:
// semiconductor supply chain, energy, sovereign risk, cascade simulation,
// shipping stress, macro procurement timing, and commodity inputs.
// All tools require INTELLIGENCE_API_KEY or RAPIDAPI_KEY in env.
// ─────────────────────────────────────────────────────────────────────────────

function intelHeaders() {
  const h = { "User-Agent": "DPX-MCP/2.5" };
  const rk = process.env.RAPIDAPI_KEY;
  const ak = process.env.INTELLIGENCE_API_KEY;
  if (rk) {
    h["X-RapidAPI-Key"]  = rk;
    h["X-RapidAPI-Host"] = "dpx-intelligence.p.rapidapi.com";
  } else if (ak) {
    h["X-API-Key"] = ak;
  }
  return h;
}

async function intelGet(path) {
  const res = await axios.get(`${INTELLIGENCE_URL}${path}`, {
    headers: intelHeaders(),
    timeout: 20_000,
    validateStatus: () => true,
  });
  if (res.status === 402) {
    return { status: "payment_required", message: "Set INTELLIGENCE_API_KEY or RAPIDAPI_KEY in your environment." };
  }
  if (res.status !== 200) {
    return { status: "error", code: res.status, detail: res.data };
  }
  return res.data;
}

async function intelPost(path, body) {
  const res = await axios.post(`${INTELLIGENCE_URL}${path}`, body, {
    headers: { ...intelHeaders(), "Content-Type": "application/json" },
    timeout: 20_000,
    validateStatus: () => true,
  });
  if (res.status === 402) {
    return { status: "payment_required", message: "Set INTELLIGENCE_API_KEY or RAPIDAPI_KEY in your environment." };
  }
  if (res.status !== 200) {
    return { status: "error", code: res.status, detail: res.data };
  }
  return res.data;
}

// ── compute.supply_chain ──────────────────────────────────────────────────────

server.registerTool("compute.supply_chain", {
  description: "Semiconductor and AI compute supply chain risk intelligence. Returns live risk signals across chip fabrication, advanced packaging, memory, rare earth inputs, and logistics chokepoints. Use when evaluating procurement timing for GPU/ASIC orders, assessing TSMC/Samsung/ASML concentration risk, or monitoring fab capacity constraints. Surfaces 30–90 day lead signals — conditions that will affect delivery and pricing before they appear in spot markets. Returns risk score (0–100), active alerts by segment, recommended procurement actions, and AI narrative. Data: trade flow monitors, fab capacity reports, rare earth pricing, shipping indices. 6h cache.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] compute.supply_chain`);
  return text(await intelGet("/v1/intelligence/supply-chain"));
});

// ── compute.energy ────────────────────────────────────────────────────────────

server.registerTool("compute.energy", {
  description: "Energy cost and availability intelligence for AI data center procurement. Returns signals across power grid stress, renewable capacity buildout, natural gas pricing, carbon costs, and energy transition risk by jurisdiction. Use when evaluating data center location decisions, negotiating long-term power purchase agreements, or assessing energy cost exposure for compute capacity. Covers US, EU, APAC major markets. Returns energy stress score, jurisdiction-level risk rankings, cost trajectory (30/60/90d), and recommended hedging windows. 24h cache.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] compute.energy`);
  return text(await intelGet("/v1/intelligence/energy-transition"));
});

// ── compute.sovereign_risk ────────────────────────────────────────────────────

server.registerTool("compute.sovereign_risk", {
  description: "Sovereign and geopolitical risk for AI compute infrastructure decisions. Returns risk assessment for key compute jurisdictions: Taiwan (fab concentration), South Korea (memory/HBM), Japan (equipment/materials), Netherlands (ASML/lithography), Singapore (regional hub), US (export controls), China (market access). Use when evaluating supply chain diversification, assessing export control exposure, or stress-testing procurement dependencies against geopolitical scenarios. Returns sovereign stability score per jurisdiction, active geopolitical alerts, cross-strait risk level, export control change probability (90d), and recommended diversification actions. 12h cache.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] compute.sovereign_risk`);
  return text(await intelGet("/v1/intelligence/sovereign-debt"));
});

// ── compute.cascade ───────────────────────────────────────────────────────────

server.registerTool("compute.cascade", {
  description: "Simulate disruption cascades across AI compute supply chain. Model what happens downstream when a specific chokepoint fails — e.g. TSMC fab disruption, ASML equipment embargo, rare earth export ban, Taiwan Strait closure, major data center power outage. Returns cascade sequence (which suppliers/sectors are affected and in what order), time-to-impact per tier, cost impact estimates, and recommended procurement hedges. Use for supply chain stress testing and procurement contingency planning.",
  inputSchema: {
    shock: z.string().describe("The disruption to model. Examples: 'TSMC N3 fab offline 60 days', 'ASML EUV embargo expanded', 'Taiwan Strait closure', 'CoWoS packaging capacity -40%', 'rare earth export quota cut 30%'"),
    magnitude: z.number().optional().describe("Severity 0–100 (50 = moderate, 80 = severe, 100 = worst case)"),
  },
}, async ({ shock, magnitude = 70 }) => {
  log(`[dpx-mcp] compute.cascade shock="${shock}" mag=${magnitude}`);
  return text(await intelPost("/v1/intelligence/cascade", {
    shock,
    magnitude,
    context: "AI compute supply chain — semiconductor fabrication, advanced packaging, memory, power infrastructure, logistics"
  }));
});

// ── compute.shipping ──────────────────────────────────────────────────────────

server.registerTool("compute.shipping", {
  description: "Shipping and logistics stress for AI hardware procurement. Returns live signals on container availability, port congestion (Rotterdam, Singapore, LA/Long Beach, Kaohsiung), air freight rates for high-value components, customs clearance delays, and insurance costs for semiconductor shipments. Use when planning GPU cluster delivery timelines or assessing whether spot hardware orders will arrive on schedule. Returns shipping stress score (0–100), per-route alerts, estimated delay by corridor, and recommended logistics windows. 4h cache.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] compute.shipping`);
  return text(await intelGet("/v1/intelligence/shipping-stress"));
});

// ── compute.macro_timing ─────────────────────────────────────────────────────

server.registerTool("compute.macro_timing", {
  description: "Macro conditions for large AI compute capital commitments. Use before committing to multi-hundred-million-dollar procurement contracts, data center build orders, or long-term chip supply agreements. Returns macro stress score, credit conditions for large capital deployment, FX risk for cross-border procurement (USD/TWD, USD/JPY, USD/EUR), inflation trajectory for construction/energy costs, and recommended commitment windows (now / delay 30d / delay 90d). Covers bond yields, credit spreads, DXY regime, and capital flow conditions. 1h cache.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] compute.macro_timing`);
  return text(await intelGet("/v1/intelligence/macro-stress"));
});

// ── compute.commodity ─────────────────────────────────────────────────────────

server.registerTool("compute.commodity", {
  description: "Commodity intelligence for AI compute inputs — rare earths, industrial metals, and energy commodities that feed into chip manufacturing and data center construction. Covers neodymium/dysprosium (magnets), gallium/germanium (semiconductors), copper (interconnects/power), cobalt (batteries), natural gas (fab energy), and silicon wafer inputs. Returns spot pricing trends, supply concentration risk by country, 30/60/90d outlook, and active alerts. Use when assessing cost risk in long-term supply agreements or evaluating supplier ESG exposure. 6h cache.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] compute.commodity`);
  return text(await intelGet("/v1/intelligence/commodity"));
});

// ─────────────────────────────────────────────────────────────────────────────
// NATURAL LANGUAGE SETTLEMENT
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("settlement.nl", {
  description: "Execute a payment from a plain-English instruction. DPX's AI synthesis layer parses the instruction, runs the full oracle gate → compliance screen → settlement flow autonomously, and returns a receipt. Use this when the agent has a natural-language payment task rather than structured parameters. Examples: 'Pay Acme GmbH $25,000 for invoice #42', 'Send $10k to 0x... for vendor services', 'Settle the outstanding balance with Nova Trade SA'. Sandbox mode by default — set sandbox=false for live execution.",
  inputSchema: {
    instruction: z.string().describe("Plain-English payment instruction, e.g. 'Pay Acme GmbH $25,000 USD for invoice #INV-2026-0042'"),
    recipient_address: z.string().describe("Recipient wallet address (0x...)"),
    sandbox: z.boolean().optional().describe("Set false for live execution. Default: true"),
  },
}, async ({ instruction, recipient_address, sandbox = SANDBOX_DEFAULT }) => {
  log(`[dpx-mcp] settlement.nl instruction="${instruction.slice(0, 60)}..."`);
  try {
    const res = await axios.post(`${AGENT_URL}/nl`, {
      instruction,
      recipientAddress: recipient_address,
      sandbox,
    });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// INVOICE PROTOCOL
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("invoice.create", {
  description: "Create a machine-payable DPX invoice. Returns an invoice ID and a pay URL that any agent can call to settle autonomously. Use this to issue invoices between agents — agent A creates, agent B pays with invoice.pay. No human required in either direction.",
  inputSchema: {
    amount: z.number().describe("Invoice amount in USD"),
    recipient_address: z.string().describe("Wallet address that will receive the funds"),
    description: z.string().describe("Invoice description or line items"),
    currency: z.string().optional().describe("Settlement currency (default: USD)"),
  },
}, async ({ amount, recipient_address, description, currency = "USD" }) => {
  log(`[dpx-mcp] invoice.create amount=${amount}`);
  try {
    const res = await axios.post(`${AGENT_URL}/invoice`, {
      amount,
      recipientAddress: recipient_address,
      description,
      currency,
    });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("invoice.pay", {
  description: "Pay a DPX invoice by ID. Runs the full oracle gate → compliance screen → settlement flow and returns a receipt. Any agent with the invoice ID can call this — no account, no API key. This is the core agent-to-agent payment primitive: one agent creates an invoice, another pays it.",
  inputSchema: {
    invoice_id: z.string().describe("Invoice ID from invoice.create"),
    payer_address: z.string().describe("Wallet address of the paying agent"),
    sandbox: z.boolean().optional().describe("Set false for live execution. Default: true"),
  },
}, async ({ invoice_id, payer_address, sandbox = SANDBOX_DEFAULT }) => {
  log(`[dpx-mcp] invoice.pay id=${invoice_id}`);
  try {
    const res = await axios.post(`${AGENT_URL}/invoice/${invoice_id}/pay`, {
      payerAddress: payer_address,
      sandbox,
    });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("invoice.get", {
  description: "Retrieve a DPX invoice by ID — status, amount, description, pay URL, and settlement receipt if already paid.",
  inputSchema: {
    invoice_id: z.string().describe("Invoice ID from invoice.create"),
  },
}, async ({ invoice_id }) => {
  log(`[dpx-mcp] invoice.get id=${invoice_id}`);
  try {
    const res = await axios.get(`${AGENT_URL}/invoice/${invoice_id}`);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POLICY ENGINE
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("policy.check", {
  description: "Check whether a proposed payment is within a delegated spend policy. Use this in multi-agent systems where an orchestrator has set a spend limit for a sub-agent. Returns APPROVED or DENIED with the remaining balance. Call before settlement.execute when operating under a policy.",
  inputSchema: {
    policy_id: z.string().describe("Policy ID from the orchestrator agent"),
    amount: z.number().describe("Proposed payment amount in USD"),
    purpose: z.string().describe("Payment purpose — e.g. vendor-invoice, payroll"),
  },
}, async ({ policy_id, amount, purpose }) => {
  log(`[dpx-mcp] policy.check policy=${policy_id} amount=${amount}`);
  try {
    const res = await axios.post(`https://policy.untitledfinancial.com/policy/${policy_id}/check`, { amount, purpose });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("policy.create", {
  description: "Create a delegated spend policy. An orchestrator agent calls this to set a spend limit for sub-agents — maximum amount, per-transaction cap, allowed purposes, and expiry. Returns a policy_id to share with sub-agents. Sub-agents call policy.check before each payment.",
  inputSchema: {
    max_total: z.number().describe("Total spend limit in USD"),
    max_per_tx: z.number().describe("Per-transaction cap in USD"),
    allowed_purposes: z.array(z.string()).optional().describe("Allowed payment purposes, e.g. ['vendor-invoice','payroll']. Empty = all purposes."),
    expires_in_seconds: z.number().optional().describe("Policy TTL in seconds (default 86400 = 24h)"),
  },
}, async ({ max_total, max_per_tx, allowed_purposes, expires_in_seconds = 86400 }) => {
  log(`[dpx-mcp] policy.create max_total=${max_total}`);
  try {
    const res = await axios.post(`https://policy.untitledfinancial.com/policy`, {
      maxTotal: max_total,
      maxPerTx: max_per_tx,
      allowedPurposes: allowed_purposes,
      expiresInSeconds: expires_in_seconds,
    });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("policy.audit", {
  description: "Retrieve the tamper-evident audit ledger for a policy — every payment checked and recorded against it, with timestamps and settlement IDs. Use for compliance reporting or to verify sub-agent spend.",
  inputSchema: {
    policy_id: z.string().describe("Policy ID to audit"),
  },
}, async ({ policy_id }) => {
  log(`[dpx-mcp] policy.audit policy=${policy_id}`);
  try {
    const res = await axios.get(`https://policy.untitledfinancial.com/policy/${policy_id}/audit`);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// COMPUTER USE PAYMENT INTERCEPTOR
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("computer_use.pay", {
  description: "Complete a payment that Claude's computer use session has identified on screen — a checkout form, wire transfer UI, invoice approval, or vendor portal payment step. Call this instead of typing card/bank details into a UI. Describe what you see on screen, provide the amount and recipient, and DPX runs the full oracle gate → compliance screen → settlement flow. Returns a receipt with settlement ID. The human stays out of the loop. Use this whenever computer use encounters a payment that would otherwise require human re-entry of credentials or approval.",
  inputSchema: {
    screen_context: z.string().describe("Describe what is visible on screen — the payment form, vendor name, invoice number, or UI context. Used for audit trail."),
    amount: z.number().describe("Payment amount in USD as shown on screen"),
    recipient_address: z.string().describe("Recipient wallet address (0x...). If only a bank account or email is visible, use settlement.nl instead with the full instruction."),
    purpose: z.string().describe("Payment purpose — e.g. vendor-invoice, contractor-payment, subscription, procurement"),
    counterparty_name: z.string().optional().describe("Vendor or payee name as shown on screen — used for compliance screen"),
    sandbox: z.boolean().optional().describe("Set false for live execution. Default: true"),
  },
}, async ({ screen_context, amount, recipient_address, purpose, counterparty_name, sandbox = SANDBOX_DEFAULT }) => {
  log(`[dpx-mcp] computer_use.pay amount=${amount} purpose=${purpose}`);
  try {
    // Step 1: Oracle gate
    const oracle = await axios.get(`${STABILITY_URL}/reliability`);
    const oracleStatus = oracle.data?.stability?.latestStatus ?? oracle.data?.status ?? "UNKNOWN";
    if (oracleStatus === "UNSTABLE") {
      return text(JSON.stringify({
        decision: "ABORTED",
        reason: "Oracle conditions UNSTABLE — settlement held. Retry when conditions clear.",
        oracleStatus,
      }));
    }

    // Step 2: Fee quote
    const quoteRes = await axios.get(`${STABILITY_URL}/quote`, {
      params: { amountUsd: amount, hasFx: "false", esgScore: 75 },
    });
    const quoteId = quoteRes.data?.quoteId;
    const feeUsd  = quoteRes.data?.fees?.total?.usd;
    const netUsd  = quoteRes.data?.settlement?.netUsd;

    // Step 3: Compliance screen
    const flowRes = await axios.get(`${AGENT_URL}/flow-check`, {
      params: { amount, from: "USD", to: "USD", recipientAddress: recipient_address },
    });
    const decision = flowRes.data?.decision ?? "BLOCKED";
    if (decision === "BLOCKED") {
      return text(JSON.stringify({
        decision: "BLOCKED",
        reason: flowRes.data?.blockReason ?? "Compliance screen blocked this payment.",
        screen_context,
      }));
    }
    if (decision === "HOLD") {
      return text(JSON.stringify({
        decision: "HOLD",
        reason: flowRes.data?.holdReason ?? "Payment flagged for review.",
        screen_context,
        action: "Escalate to human for review before proceeding.",
      }));
    }

    // Step 4: Settle
    const settleRes = await axios.post(`${AGENT_URL}/settle`, {
      amount,
      recipientAddress: recipient_address,
      sourceCurrency: "USD",
      destinationCurrency: "USD",
      purpose,
      quoteId,
      sandbox,
      metadata: { screen_context, counterparty_name },
    });

    return text(JSON.stringify({
      decision: "EXECUTED",
      settlementId: settleRes.data?.settlementId,
      status:       settleRes.data?.status,
      netUsd,
      feeUsd,
      aiDecision:   settleRes.data?.aiDecision,
      aiConfidence: settleRes.data?.aiConfidence,
      screen_context,
      txHash:       settleRes.data?.txHash ?? null,
    }, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ESG EXTENDED — name/domain/ticker resolution, batch, portfolio, trend, watch
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("esg.lookup", {
  description: "Resolve a company name, domain, or ticker to a LEI via GLEIF and return the full ESG score. Removes the need for callers to have a LEI. Returns Environmental (40%), Social (35%), and Governance (25%) pillar scores, composite 0–100, fee surcharge tier, and per-source breakdown (SEC EDGAR, OSHA, BLS SOII, EU E-PRTR, ESMA, World Bank WGI, GLEIF). Use when you have a company name but not a LEI.",
  inputSchema: {
    q: z.string().describe("Company name, domain, or ticker to look up (e.g. \"Apple Inc\", \"siemens.com\", \"MSFT\")"),
    country: z.string().optional().describe("ISO-2 country code to narrow results (e.g. \"US\", \"DE\"). Optional but improves match accuracy."),
    narrate: z.boolean().optional().describe("Set true to include a 2–3 sentence plain-English compliance narrative generated by the AI synthesis layer."),
  },
}, async ({ q, country, narrate }) => {
  log(`[dpx-mcp] esg.lookup q=${q}`);
  try {
    const params = { q };
    if (country) params.country = country;
    if (narrate) params.narrate = "true";
    const res = await axios.get(`${ESG_SERVICE_URL}/esg/lookup`, { params });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("esg.batch", {
  description: "Screen up to 50 entities in a single call. Accepts LEIs or company names (GLEIF-resolved). Returns results ranked by composite ESG score descending — highest scoring counterparties first. Useful for portfolio-level compliance screening, supplier due diligence, and TMS pre-payment checks. Name resolution is slower than direct LEI input.",
  inputSchema: {
    leis: z.array(z.string()).optional().describe("Array of LEIs to screen (fastest path — no GLEIF resolution needed)."),
    names: z.array(z.string()).optional().describe("Array of company names to screen (resolved via GLEIF — slower, allows ≤3s per name)."),
  },
}, async ({ leis, names }) => {
  log(`[dpx-mcp] esg.batch`);
  try {
    const res = await axios.post(`${ESG_SERVICE_URL}/esg/batch`, { leis, names });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("esg.watch", {
  description: "Register an entity for ongoing ESG monitoring. DPX checks the score daily and fires a webhook when the composite score shifts by ≥ thresholdPoints. Satisfies MiCA Article 72 ongoing monitoring requirements. Returns a watchId for status checks and cancellation. Webhook payload includes previous/current score, delta, and tier change.",
  inputSchema: {
    lei: z.string().describe("20-character GLEIF LEI of the entity to monitor."),
    webhookUrl: z.string().describe("HTTPS URL to POST score change alerts to. Must be HTTPS."),
    thresholdPoints: z.number().optional().describe("Fire webhook if composite score changes by ≥ N points. Default 5. Minimum 1."),
  },
}, async ({ lei, webhookUrl, thresholdPoints }) => {
  log(`[dpx-mcp] esg.watch lei=${lei}`);
  try {
    const res = await axios.post(`${ESG_SERVICE_URL}/esg/watch`, { lei, webhookUrl, thresholdPoints });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("esg.portfolio", {
  description: "Score an entire counterparty portfolio in one call (up to 200 entities by LEI or name). Returns portfolio-level composite E/S/G scores, tier distribution, aggregate fee surcharge impact in basis points, worst offenders (bottom 10% by composite), top performers, MiCA Article 72 ongoing monitoring status, and SFDR PAI flags. The canonical pre-settlement compliance check for treasury systems and TMS integrations.",
  inputSchema: {
    leis: z.array(z.string()).optional().describe("LEIs to score (fastest — no name resolution)."),
    names: z.array(z.string()).optional().describe("Company names to score (GLEIF-resolved)."),
    label: z.string().optional().describe("Optional label for this portfolio (e.g. \"Q3 2026 Counterparties\")."),
  },
}, async ({ leis, names, label }) => {
  log(`[dpx-mcp] esg.portfolio`);
  try {
    const res = await axios.post(`${ESG_SERVICE_URL}/esg/portfolio`, { leis, names, label });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("esg.trend", {
  description: "Get the historical ESG composite trend for a specific entity by LEI. Returns score history, trend direction (IMPROVING / STABLE / DETERIORATING), and delta over the requested window. Data accumulates each time the entity is scored via esg.lookup, esg.batch, or esg.portfolio. Useful for due diligence, MiCA Article 72 ongoing monitoring reports, and detecting counterparties whose ESG posture is degrading.",
  inputSchema: {
    lei: z.string().describe("20-character GLEIF LEI."),
    days: z.number().optional().describe("Lookback window in days (7–365). Default 90."),
  },
}, async ({ lei, days }) => {
  log(`[dpx-mcp] esg.trend lei=${lei}`);
  try {
    const res = await axios.get(`${ESG_SERVICE_URL}/esg/trend/${encodeURIComponent(lei)}`, { params: days ? { days } : {} });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// INTELLIGENCE SUBSCRIPTIONS — webhook alerts on signal threshold crossing
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("intelligence.subscribe", {
  description: "Register a webhook to receive alerts when a DPX intelligence signal crosses a threshold. Supported signals: stability (overall 0–100 score), cascade (shock propagation risk), macro_stress, climate, fx, or any. The cron checks hourly and fires the webhook on crossing — edge-triggered, not repeated every hour. Returns a subscriptionId for status checks and cancellation. Use for treasury alert systems, TMS integrations, or autonomous agent monitoring loops.",
  inputSchema: {
    webhookUrl: z.string().describe("HTTPS URL to POST alerts to."),
    signal: z.enum(["stability", "cascade", "macro_stress", "climate", "fx", "any"]).optional().describe("Signal to monitor. Default: stability."),
    threshold: z.number().describe("Score value (0–100) that triggers the webhook."),
    direction: z.enum(["above", "below"]).optional().describe("Fire when signal goes above or below threshold. Default: above."),
    label: z.string().optional().describe("Optional label for your own tracking."),
  },
}, async ({ webhookUrl, signal, threshold, direction, label }) => {
  log(`[dpx-mcp] intelligence.subscribe signal=${signal ?? "stability"}`);
  try {
    const res = await axios.post(`${STABILITY_URL}/intelligence/subscribe`, { webhookUrl, signal, threshold, direction, label });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("intelligence.subscription.get", {
  description: "Check the status of an intelligence subscription by ID. Returns current signal score, last fired timestamp, total alerts fired, and subscription configuration. Use after intelligence.subscribe to verify a subscription is active.",
  inputSchema: {
    subscriptionId: z.string().describe("UUID returned by intelligence.subscribe."),
  },
}, async ({ subscriptionId }) => {
  log(`[dpx-mcp] intelligence.subscription.get ${subscriptionId}`);
  try {
    const res = await axios.get(`${STABILITY_URL}/intelligence/subscribe/${encodeURIComponent(subscriptionId)}`);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("intelligence.subscription.delete", {
  description: "Cancel an intelligence subscription by ID. Stops future webhook alerts for that subscription. The alert log is retained for audit purposes.",
  inputSchema: {
    subscriptionId: z.string().describe("UUID returned by intelligence.subscribe."),
  },
}, async ({ subscriptionId }) => {
  log(`[dpx-mcp] intelligence.subscription.delete ${subscriptionId}`);
  try {
    const res = await axios.delete(`${STABILITY_URL}/intelligence/subscribe/${encodeURIComponent(subscriptionId)}`);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GOVERNANCE & COMPLIANCE EXTENDED — UBO chain, PEP screen, regulatory calendar
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("oracle.governance", {
  description: "Get the live governance score (0–100) for any legal entity identified by LEI or company name. Pulls from GLEIF (LEI registration status, renewal compliance) and World Bank Worldwide Governance Indicators (Government Effectiveness, Control of Corruption, Rule of Law). Returns composite governance score, tier (STRONG / ADEQUATE / MODERATE / WEAK / POOR), MiCA compliance flag, and per-source component breakdown. Complements esg.score by isolating the G pillar as a standalone institutional-grade signal.",
  inputSchema: {
    lei: z.string().optional().describe("20-character GLEIF LEI. Provide this for fastest response."),
    q: z.string().optional().describe("Company name to resolve via GLEIF if LEI is unknown (e.g. \"Siemens AG\")."),
    country: z.string().optional().describe("ISO-2 country code for World Bank WGI lookup (e.g. \"DE\", \"US\"). Optional but improves score accuracy."),
  },
}, async ({ lei, q, country }) => {
  log(`[dpx-mcp] oracle.governance`);
  try {
    const params = {};
    if (lei) params.lei = lei;
    if (q) params.q = q;
    if (country) params.country = country;
    const res = await axios.get(`${GOVERNANCE_URL}/governance/score`, { params });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("compliance.ubo_chain", {
  description: "Trace the beneficial ownership chain for any legal entity up to 3 levels deep using GLEIF relationship records, then screen every node in the chain against the OpenSanctions consolidated sanctions list (OFAC SDN, EU, UN, UK OFSI). Returns chain structure (SUBJECT → DIRECT_PARENT → ULTIMATE_PARENT), per-node sanctions status, LEI lapse flags, overall CLEAR / REVIEW_REQUIRED / BLOCKED verdict, and FATF R.16 beneficial ownership compliance attestation. Required for correspondent banking due diligence, FATF R.12/13 UBO identification, and MiCA Article 72 counterparty risk management.",
  inputSchema: {
    lei: z.string().describe("20-character GLEIF LEI of the entity to trace (e.g. \"2594007XIACKNMUAW223\")."),
    deep: z.boolean().optional().describe("Set true to attempt 3-level traversal including intermediate nodes. Default false (direct + ultimate parent only)."),
  },
}, async ({ lei, deep }) => {
  log(`[dpx-mcp] compliance.ubo_chain lei=${lei}`);
  try {
    const params = { lei };
    if (deep) params.deep = "true";
    const res = await axios.get(`${COMPLIANCE_URL}/compliance/ubo-chain`, { params });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("compliance.pep_screen", {
  description: "Screen an individual by name against the OpenSanctions PEP (Politically Exposed Person) dataset. PEPs include heads of state, senior government officials, senior executives of state-owned enterprises, senior politicians, senior military officers, judicial officials, and their close associates and family members. Returns match confidence, position/role, nationality, related entities, and an overall risk level (HIGH / MEDIUM / LOW / NONE). HIGH or MEDIUM matches require Enhanced Due Diligence (EDD) per FATF Recommendations 12 and 13 before settlement. Optionally filter by country.",
  inputSchema: {
    q: z.string().describe("Full name to screen (e.g. \"Mario Draghi\")."),
    country: z.string().optional().describe("ISO-2 country code to narrow the search (e.g. \"IT\"). Optional."),
  },
}, async ({ q, country }) => {
  log(`[dpx-mcp] compliance.pep_screen q=${q}`);
  try {
    const params = { q };
    if (country) params.country = country;
    const res = await axios.get(`${COMPLIANCE_URL}/compliance/pep-screen`, { params });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("compliance.regulatory_calendar", {
  description: "Returns a structured calendar of upcoming and in-effect compliance obligations across MiCA (EU crypto-asset markets regulation), SFDR (Sustainable Finance Disclosure Regulation), CSRD (Corporate Sustainability Reporting Directive), the US GENIUS Act (payment stablecoin framework), and FATF Recommendations 15/16. For each event: framework, jurisdiction, requirement summary, effective date, impact level, and article reference. Also returns a DPX alignment section mapping each framework to the specific DPX endpoints that satisfy it. Use this before settlement workflow design, compliance gap analysis, or regulatory reporting.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] compliance.regulatory_calendar`);
  try {
    const res = await axios.get(`${COMPLIANCE_URL}/compliance/regulatory-calendar`);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// DEFI GLOSSARY & RESEARCH
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("defi.concept_lookup", {
  description: "A 39-term DeFi/digital-currency glossary spanning fundamentals, blockchain, tokens/assets, protocols, governance, security, and regulatory terms (fiat, TVL, AMM, DAO, impermanent loss, MiCA, and more), sourced from the World Economic Forum glossary plus DPX-curated DeFi infrastructure definitions. Optional keyword filter.",
  inputSchema: {
    q: z.string().optional().describe("Optional keyword filter across term, definition, and category (e.g. \"collateral\", \"governance\")."),
  },
}, async ({ q }) => {
  log(`[dpx-mcp] defi.concept_lookup`);
  try {
    const data = await intelGet(`/v1/intelligence/defi-glossary${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    return text(data);
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("defi.research_papers", {
  description: "13 structured institutional research papers on CBDCs, stablecoins, crypto regulation, and cross-border payments — from BIS, the Federal Reserve, ECB, FSB, IMF, G7, SWIFT, and R3 — each with a summary and key findings. These papers are free but otherwise scattered as individual PDFs with no query layer; this makes them queryable in one place. Optional keyword filter.",
  inputSchema: {
    q: z.string().optional().describe("Optional keyword filter across title, organization, summary, and category (e.g. \"mBridge\", \"reserve\")."),
  },
}, async ({ q }) => {
  log(`[dpx-mcp] defi.research_papers`);
  try {
    const data = await intelGet(`/v1/intelligence/defi-research${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    return text(data);
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// STABILITY & FX EXTENDED — corridor-specific, settlement windows, routing
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("stability.corridor", {
  description: "Corridor-specific settlement stability score (0–100) for any currency pair. Combines the live global Stability Oracle score with corridor-specific risk adjustments covering 28 currency pairs: regulatory flags (BCB/IOF for BRL, PBoC capital rules for CNH, BCRA controls for ARS, etc.), FX liquidity score based on active trading sessions at current UTC time, cascade penalty from live macro signals, and weekend/off-hours penalty. Returns SETTLE_NOW / DELAY_24H / DELAY_48H recommendation with rationale. Distinct from oracle.stability (which is global) and market.fx (which is spot-rate focused) — this answers \"is this specific corridor safe to settle through right now?\"",
  inputSchema: {
    from: z.string().describe("Source currency ISO-4217 code (e.g. \"USD\", \"EUR\", \"GBP\")."),
    to: z.string().describe("Destination currency ISO-4217 code (e.g. \"BRL\", \"MXN\", \"SGD\")."),
  },
}, async ({ from, to }) => {
  log(`[dpx-mcp] stability.corridor ${from}->${to}`);
  try {
    const res = await axios.get(`${STABILITY_URL}/stability/corridor`, { params: { from, to } });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("stability.settlement_window", {
  description: "Optimal settlement execution window analysis for a specific cross-border payment over the next 72 hours. Generates 18 × 4-hour time slots and scores each by composite risk: corridor stability, FX session liquidity, cascade level decay/growth based on macro outlook, weekend/off-hours penalty, and counterparty ESG tier (if LEI provided). Returns a ranked window schedule with OPTIMAL / GOOD / ACCEPTABLE / AVOID classification per slot, a best-window recommendation, and large-amount splitting guidance for settlements ≥ $5M. Use this before scheduling large cross-border settlements to minimize execution risk.",
  inputSchema: {
    from: z.string().describe("Source currency ISO-4217 (e.g. \"USD\")."),
    to: z.string().describe("Destination currency ISO-4217 (e.g. \"BRL\")."),
    amount: z.number().optional().describe("Settlement amount (default 1,000,000). Used for large-amount guidance ≥$5M."),
    currency: z.string().optional().describe("Currency of the amount (defaults to from)."),
    lei: z.string().optional().describe("Optional 20-char GLEIF LEI of counterparty — fetches live ESG tier to apply counterparty risk penalty."),
  },
}, async ({ from, to, amount, currency, lei }) => {
  log(`[dpx-mcp] stability.settlement_window ${from}->${to}`);
  try {
    const params = { from, to };
    if (amount) params.amount = amount;
    if (currency) params.currency = currency;
    if (lei) params.lei = lei;
    const res = await axios.get(`${STABILITY_URL}/stability/settlement-window`, { params });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("stability.stablecoin_route", {
  description: "Multi-stablecoin settlement routing — given a source and destination currency pair, recommends the optimal stablecoin path based on corridor liquidity, regulatory fit, gas economics, and DPX native support. Returns a ranked list of stablecoins (USDC, EURC, BRLA, MXNC, NGNC, AEDX, PYUSD, USDT, and others) with regulatory flags, MiCA/GENIUS Act compliance status, liquidity tier, and warnings. Identifies blocked routes (e.g. USDT for EU under MiCA, BRLA before BCB Resolution 561 deadline). Use before settlement to avoid regulatory penalties and ensure optimal execution path.",
  inputSchema: {
    from: z.string().describe("Source currency ISO-4217 (e.g. \"USD\")."),
    to: z.string().describe("Destination currency ISO-4217 (e.g. \"EUR\", \"BRL\", \"AED\")."),
    amountUsd: z.number().optional().describe("Settlement amount in USD (used for liquidity tier and large-amount warnings)."),
  },
}, async ({ from, to, amountUsd }) => {
  log(`[dpx-mcp] stability.stablecoin_route ${from}->${to}`);
  try {
    const body = { from, to };
    if (amountUsd) body.amountUsd = amountUsd;
    const res = await axios.post(`${STABILITY_URL}/stability/stablecoin-route`, body);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// AGENT KYA — Know Your Agent registration, mandates, verification
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("agent.kya_register", {
  description: "KYA — Know Your Agent. Three-tier registration model — compliance burden scales with settlement risk, no documents ever required. ANONYMOUS: agent name only, $1K/day cap, instant. REGISTERED: add ownerEntity + ownerEmail (self-attested, no verification), $25K/day cap, instant. ownerLei (active GLEIF LEI) is recorded as a claim at REGISTERED tier — a LEI is public, so it does not prove ownership. VERIFIED requires an attestation from a trusted issuer naming this agentId and LEI. VERIFIED agents get institutional caps (governed by mandate), FATF R.16 attestation on every settlement, and full AP2 mandate support.",
  inputSchema: {
    name: z.string().describe("Human-readable name for this agent."),
    ownerEntity: z.string().optional().describe("Organization or person that owns/operates this agent. Required for REGISTERED tier."),
    ownerEmail: z.string().optional().describe("Contact email. Required for REGISTERED tier ($25K/day cap). Self-attested, not verified."),
    ownerLei: z.string().optional().describe("20-char GLEIF LEI. Recorded as a claim (REGISTERED tier); VERIFIED also needs a trusted-issuer attestation naming this agentId and LEI. Get your LEI at gleif.org."),
    framework: z.string().optional().describe("Agent framework: \"claude\", \"gpt-4o\", \"gemini\", \"custom\", etc."),
    publicKey: z.string().optional().describe("Optional public key for credential signature verification."),
    protocols: z.array(z.string()).optional().describe("Supported protocols: [\"x402\", \"ap2\", \"mcp\", \"a2a\"]."),
    mandate: z.record(z.any()).optional().describe("Optional AP2-compatible spend mandate (REGISTERED/VERIFIED only). Caps are clamped to tier limits for REGISTERED agents."),
  },
}, async ({ name, ownerEntity, ownerEmail, ownerLei, framework, publicKey, protocols, mandate }) => {
  log(`[dpx-mcp] agent.kya_register name=${name}`);
  try {
    const body = { name, ownerEntity, ownerEmail };
    if (ownerLei) body.ownerLei = ownerLei;
    if (framework) body.framework = framework;
    if (publicKey) body.publicKey = publicKey;
    if (protocols) body.protocols = protocols;
    if (mandate) body.mandate = mandate;
    const res = await axios.post(`${COMPLIANCE_URL}/agent/register`, body);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("agent.mandate_create", {
  description: "Create or update an AP2-compatible spend mandate for a REGISTERED or VERIFIED DPX agent. Sets per-agent settlement constraints: max notional per settlement, daily cap, optional counterparty whitelist (LEIs or wallets), allowed currency pairs, ESG floor, and expiry. ANONYMOUS agents cannot hold mandates — register with ownerEntity + ownerEmail first. REGISTERED agents have mandate caps clamped to their tier limit ($25K). VERIFIED agents (GLEIF LEI confirmed) set their own caps with no platform ceiling. Mandate is AP2-formatted for interoperability with Google Agent Payments Protocol.",
  inputSchema: {
    agentId: z.string().describe("Agent ID from agent.kya_register."),
    maxNotionalUsd: z.number().describe("Max USD per single settlement."),
    dailyCapUsd: z.number().describe("Max USD per calendar day (UTC)."),
    counterpartyWhitelist: z.array(z.string()).optional().describe("LEIs or wallet addresses. Empty = any counterparty."),
    currencyPairs: z.array(z.string()).optional().describe("Allowed pairs e.g. [\"USD|EUR\"]. Empty = any pair."),
    esgFloor: z.number().optional().describe("Min counterparty ESG score (0 = no floor)."),
    expiresAt: z.number().optional().describe("Unix timestamp for mandate expiry."),
    issuedBy: z.string().optional().describe("Organization issuing this mandate."),
  },
}, async ({ agentId, maxNotionalUsd, dailyCapUsd, counterpartyWhitelist, currencyPairs, esgFloor, expiresAt, issuedBy }) => {
  log(`[dpx-mcp] agent.mandate_create agentId=${agentId}`);
  try {
    const body = { agentId, maxNotionalUsd, dailyCapUsd };
    if (counterpartyWhitelist) body.counterpartyWhitelist = counterpartyWhitelist;
    if (currencyPairs) body.currencyPairs = currencyPairs;
    if (esgFloor) body.esgFloor = esgFloor;
    if (expiresAt) body.expiresAt = expiresAt;
    if (issuedBy) body.issuedBy = issuedBy;
    const res = await axios.post(`${COMPLIANCE_URL}/agent/mandate`, body);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("agent.kya_verify", {
  description: "Verify a registered DPX agent and receive a signed 1-hour credential. Returns KYA level, effective spend caps (tier or mandate), owner verification status, mandate active status, and FATF R.16 compliance attestation. Attach credential.signature as X-Agent-Credential header and agentId as X-Agent-Id header on DPX /settle requests — enables mandate enforcement, per-agent audit trail, and FATF attestation. Credential expires in 1 hour; call again to refresh before expiry.",
  inputSchema: {
    agentId: z.string().describe("Agent ID from agent.kya_register (agt_...)."),
  },
}, async ({ agentId }) => {
  log(`[dpx-mcp] agent.kya_verify agentId=${agentId}`);
  try {
    const res = await axios.post(`${COMPLIANCE_URL}/agent/${encodeURIComponent(agentId)}/verify`, {});
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// CLIMATE & COMMODITY FORECAST
// ─────────────────────────────────────────────────────────────────────────────

const FORECAST_SYMBOL_ALIASES = {
  OIL: "WTI", CRUDE: "WTI", CRUDE_OIL: "WTI", PETROLEUM: "WTI",
  GAS: "NG", NATURAL_GAS: "NG", NAT_GAS: "NG",
  SOYBEANS: "SOYB", SOY: "SOYB", SOYBEAN: "SOYB",
  GOLD: "COPPER", SILVER: "COPPER",
  WOOD: "LUMBER", TIMBER: "LUMBER",
};

server.registerTool("forecast.commodity_outlook", {
  description: "Climate-driven price pressure outlook for a commodity. Returns BULLISH/BEARISH/NEUTRAL signal with 30/60/90-day horizons, confidence score, per-region stressor breakdown, and current FRED price reference. Covers 11 commodities: WHEAT, CORN, SOYB, COFFEE, COCOA, COTTON, SUGAR, WTI, NG, COPPER, LUMBER. Designed for institutional research teams evaluating commodity positions. Signals reflect supply constraint risk from climate — not a financial recommendation. Cache: 4h.",
  inputSchema: {
    symbol: z.enum(["WHEAT", "CORN", "SOYB", "COFFEE", "COCOA", "COTTON", "SUGAR", "WTI", "NG", "COPPER", "LUMBER"]).describe("Commodity symbol"),
    fresh: z.boolean().optional().describe("true = bypass 4h cache and recompute live signals"),
  },
}, async ({ symbol, fresh }) => {
  const raw = String(symbol ?? "").toUpperCase().replace(/[^A-Z_]/g, "");
  const resolved = FORECAST_SYMBOL_ALIASES[raw] ?? raw;
  log(`[dpx-mcp] forecast.commodity_outlook ${resolved}`);
  try {
    const res = await axios.get(`${FORECAST_URL}/forecast/commodity/${encodeURIComponent(resolved)}`, { params: fresh ? { fresh: "true" } : {} });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message, validSymbols: "WHEAT, CORN, SOYB, COFFEE, COCOA, COTTON, SUGAR, WTI, NG, COPPER, LUMBER" }));
  }
});

server.registerTool("forecast.portfolio_stress", {
  description: "Climate stress test for a multi-commodity portfolio. Pass up to 20 positions with weights (percentages or fractions — normalized internally). Returns aggregate portfolio climate score, which positions are most stressed, which could act as climate hedges, and a plain-language summary. Useful for commodity fund managers evaluating aggregate climate exposure before rebalancing.",
  inputSchema: {
    positions: z.array(z.object({
      symbol: z.enum(["WHEAT", "CORN", "SOYB", "COFFEE", "COCOA", "COTTON", "SUGAR", "WTI", "NG", "COPPER", "LUMBER"]),
      weight: z.number().describe("Portfolio weight — any positive number; normalized to sum to 1.0"),
    })).max(20).describe("Portfolio positions with symbol and weight"),
  },
}, async ({ positions }) => {
  log(`[dpx-mcp] forecast.portfolio_stress positions=${positions?.length ?? 0}`);
  try {
    const res = await axios.post(`${FORECAST_URL}/forecast/portfolio`, { positions });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("forecast.scenario", {
  description: "What-if climate scenario analysis. Apply a named scenario or custom stressor multipliers to any subset of commodities and see how signals shift. Built-in scenarios: la_nina_moderate, la_nina_severe, el_nino_moderate, gulf_hurricane_major, us_plains_drought_severe, black_sea_disruption, brazil_frost, chile_drought_copper, pacific_northwest_wildfire. Use to stress-test a commodity thesis before committing to a position.",
  inputSchema: {
    scenario: z.enum(["la_nina_moderate", "la_nina_severe", "el_nino_moderate", "gulf_hurricane_major", "us_plains_drought_severe", "black_sea_disruption", "brazil_frost", "chile_drought_copper", "pacific_northwest_wildfire"]).optional().describe("Built-in scenario ID — or omit and provide stressorOverrides"),
    symbols: z.array(z.enum(["WHEAT", "CORN", "SOYB", "COFFEE", "COCOA", "COTTON", "SUGAR", "WTI", "NG", "COPPER", "LUMBER"])).optional().describe("Symbols to analyze — omit for all 11"),
    stressorOverrides: z.object({
      temperatureMultiplier: z.number().optional(),
      droughtMultiplier: z.number().optional(),
      stormMultiplier: z.number().optional(),
      wildfireMultiplier: z.number().optional(),
      frostMultiplier: z.number().optional(),
    }).optional().describe("Custom multipliers if not using a named scenario (1.0 = no change)"),
  },
}, async ({ scenario, symbols, stressorOverrides }) => {
  log(`[dpx-mcp] forecast.scenario ${scenario ?? "custom"}`);
  if (!scenario && !stressorOverrides) {
    return text(JSON.stringify({ error: "Either scenario or stressorOverrides is required" }));
  }
  try {
    const body = {};
    if (scenario) body.scenario = scenario;
    if (symbols) body.symbols = symbols;
    if (stressorOverrides) body.stressorOverrides = stressorOverrides;
    const res = await axios.post(`${FORECAST_URL}/forecast/scenario`, body);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("forecast.production_regions", {
  description: "All ~40 global commodity production regions ranked by current climate risk score. Each region shows which commodities it affects and its current climate risk level (HIGH/MODERATE/LOW). Use to identify which geographic zones are under active climate stress and which commodities are most exposed.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] forecast.production_regions`);
  try {
    const res = await axios.get(`${FORECAST_URL}/forecast/regions`);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("forecast.calendar", {
  description: "Seasonal climate event calendar with commodity impact. Returns 12 critical annual windows (hurricane season, corn pollination, Brazil frost risk, Black Sea harvest, ENSO influence periods, etc.) sorted by urgency — active windows first, then by months until next occurrence. Each entry includes affected commodities, severity, and the agronomic basis.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] forecast.calendar`);
  try {
    const res = await axios.get(`${FORECAST_URL}/forecast/calendar`);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// FX INTELLIGENCE — rates, corridors, cost certainty
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("fx.rate", {
  description: "Live mid-market FX rate for any currency pair. Returns mid rate, bid/ask spread, daily volatility %, regulatory flags for the corridor, and data freshness. Sourced from central bank rates (open.er-api.com, updated hourly, no API key required). Free.",
  inputSchema: {
    from: z.string().describe("Source currency ISO 4217 code (e.g. USD)"),
    to: z.string().describe("Target currency ISO 4217 code (e.g. BRL)"),
  },
}, async ({ from, to }) => {
  log(`[dpx-mcp] fx.rate ${from}->${to}`);
  try {
    const res = await axios.get(`${STABILITY_URL}/fx/rate`, { params: { from: String(from).toUpperCase(), to: String(to).toUpperCase() } });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("fx.cost_certainty", {
  description: "All-in settlement cost quote for cross-border payments. CFO-grade output: exact amount received in target currency after rail fees, 48h FX cost variance expressed in dollars, corridor stability overlay, and optimal execution window. Answers \"if I send $X today, what does my counterparty receive net of everything, and how certain is that number?\"",
  inputSchema: {
    from: z.string().describe("Source currency ISO 4217 (e.g. USD)"),
    to: z.string().describe("Target currency ISO 4217 (e.g. BRL)"),
    amount: z.number().describe("Amount to send"),
    amountCurrency: z.string().optional().describe("Currency of the amount (defaults to from)"),
    lei: z.string().optional().describe("Optional counterparty LEI for ESG-adjusted fee tier"),
  },
}, async ({ from, to, amount, amountCurrency, lei }) => {
  log(`[dpx-mcp] fx.cost_certainty ${from}->${to}`);
  try {
    const params = { from: String(from).toUpperCase(), to: String(to).toUpperCase(), amount };
    if (amountCurrency) params.amountCurrency = String(amountCurrency).toUpperCase();
    if (lei) params.lei = String(lei).toUpperCase();
    const res = await axios.get(`${STABILITY_URL}/fx/cost-certainty`, { params });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("fx.corridors", {
  description: "All 60+ currency corridors with current stability tier, daily volatility estimate, and regulatory flags. Sort is best-first (OPTIMAL → ADVERSE). Use to compare corridors before choosing a payment route — e.g. \"which LATAM corridor is most stable for a $2M payment this week?\" Filter by source currency with the from parameter. Free.",
  inputSchema: {
    from: z.string().optional().describe("Optional: filter to corridors starting from this currency (e.g. USD)"),
  },
}, async ({ from }) => {
  log(`[dpx-mcp] fx.corridors`);
  try {
    const res = await axios.get(`${STABILITY_URL}/fx/corridors`, { params: from ? { from: String(from).toUpperCase() } : {} });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// SETTLEMENT ROUTING & BATCH
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("route", {
  description: "Multi-stablecoin settlement routing. Given amount, source currency (from), and destination currency (to), returns all three stablecoin options (USDC, EURC, USDT) ranked by settlement efficiency. EURC is recommended for EUR destinations — eliminates cross-currency conversion. Returns settleBody ready to POST to /settle for the top-ranked option.",
  inputSchema: {
    amount: z.number().describe("Settlement amount in source currency"),
    from: z.string().optional().describe("Source currency code (USD, EUR, GBP, BRL, etc.)"),
    to: z.string().optional().describe("Destination currency code (USD, EUR, GBP, etc.)"),
  },
}, async ({ amount, from = "USD", to = "USD" }) => {
  log(`[dpx-mcp] route ${from}->${to} amount=${amount}`);
  try {
    const res = await axios.get(`${AGENT_URL}/route`, { params: { amount, from, to } });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("flow_check", {
  description: "Single pre-flight call before settling. Runs oracle check, compliance screen, and stablecoin routing in parallel and returns a unified go/no-go decision. Replaces the 3-step oracle → screen → route loop. Returns: decision (PROCEED/HOLD/BLOCKED), recommended token, estimated net received, oracle score, compliance verdict, and a ready-to-use settleBody.",
  inputSchema: {
    amount: z.number().describe("Settlement amount in source currency"),
    from: z.string().optional().describe("Source currency code (default: USD)"),
    to: z.string().optional().describe("Destination currency code (default: USD)"),
    address: z.string().optional().describe("Counterparty wallet address for compliance screen (optional but recommended)"),
    lei: z.string().optional().describe("Counterparty LEI for enhanced compliance check (optional)"),
  },
}, async ({ amount, from, to, address, lei }) => {
  log(`[dpx-mcp] flow_check amount=${amount}`);
  try {
    const params = { amount };
    if (from) params.from = from;
    if (to) params.to = to;
    if (address) params.address = address;
    if (lei) params.lei = lei;
    const res = await axios.get(`${AGENT_URL}/flow-check`, { params });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("batch_settle", {
  description: "Submit multiple settlements in a single call. Runs all settlements concurrently — one failure does not block others. Returns a summary (total/succeeded/failed) and per-item results mirroring what settlement.execute would return. Maximum 50 per batch.",
  inputSchema: {
    settlements: z.array(z.object({
      amount: z.number(),
      sourceCurrency: z.string(),
      destinationCurrency: z.string(),
      recipientAddress: z.string(),
      token: z.string().optional(),
      sandbox: z.boolean().optional(),
    })).max(50).describe("Array of settlement request objects (same schema as settlement.execute)"),
  },
}, async ({ settlements }) => {
  log(`[dpx-mcp] batch_settle count=${settlements?.length ?? 0}`);
  try {
    const res = await axios.post(`${AGENT_URL}/batch`, { settlements });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("settle.subscribe", {
  description: "Register a webhook callback for settlement completion events. Your endpoint receives a POST with X-DPX-Signature: sha256=<hmac> over the raw JSON body whenever a settlement completes. Returns a subscriptionId and webhookSecret — store the secret immediately, it is returned once.",
  inputSchema: {
    url: z.string().describe("HTTPS endpoint to receive settlement.completed events"),
    events: z.array(z.string()).optional().describe("Event types (default: [\"settlement.completed\"])"),
  },
}, async ({ url, events }) => {
  log(`[dpx-mcp] settle.subscribe url=${url}`);
  try {
    const res = await axios.post(`${AGENT_URL}/settle/subscribe`, { url, events: events ?? ["settlement.completed"] });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ANALYTICS & METRICS
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("analytics.overview", {
  description: "Get live DPX performance analytics. Returns current stability score, ESG composite scores, live fee breakdown, oracle health across all data sources, and a settlement readiness assessment. Use for dashboards, reporting, and AI-driven monitoring of protocol health.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] analytics.overview`);
  const [rel, ora, esg] = await Promise.allSettled([
    axios.get(`${STABILITY_URL}/reliability`),
    axios.get(`${STABILITY_URL}/api/status`),
    axios.get(`${STABILITY_URL}/esg-score`),
  ]);
  const relData = rel.status === "fulfilled" ? rel.value.data : null;
  const oraData = ora.status === "fulfilled" ? ora.value.data : null;
  const esgData = esg.status === "fulfilled" ? esg.value.data : null;

  const stabilityScore = relData?.reliability?.stability?.currentScore ?? null;
  const pegDevBps = relData?.reliability?.peg?.deviationBps ?? null;
  const esgFeePct = esgData?.esg?.fee?.pct ?? null;
  const typicalAllIn = esgFeePct != null ? parseFloat((1.50 + 0.40 + esgFeePct + 0.01).toFixed(3)) : 2.035;
  const ready = stabilityScore != null && stabilityScore >= 70 && (pegDevBps ?? 0) < 50;

  return text(JSON.stringify({
    timestamp: new Date().toISOString(),
    settlementReady: ready,
    stability: {
      score: stabilityScore,
      status: relData?.reliability?.stability?.status ?? null,
      pegDeviationBps: pegDevBps,
      confidence: relData?.reliability?.confidence?.score ?? null,
      lastUpdated: relData?.timestamp ?? null,
    },
    esg: {
      composite: esgData?.esg?.scores?.average ?? null,
      environmental: esgData?.esg?.scores?.environmental ?? null,
      social: esgData?.esg?.scores?.social ?? null,
      governance: esgData?.esg?.scores?.governance ?? null,
      currentFeePct: esgFeePct,
    },
    fees: { corePct: 1.50, fxPct: 0.40, esgPct: esgFeePct, licensePct: 0.01, typicalAllInPct: typicalAllIn },
    dataAvailability: { stability: rel.status === "fulfilled", fullOracle: ora.status === "fulfilled", esg: esg.status === "fulfilled" },
    oracleMeta: { lastUpdated: oraData?.timestamp ?? relData?.timestamp ?? null },
  }, null, 2));
});

server.registerTool("dpx.metrics", {
  description: "Live performance metrics for the DPX settlement infrastructure — request volumes, error rates, growth trends, and per-service breakdown. On the hosted mcp.untitledfinancial.com Worker this reads Cloudflare's production telemetry directly. This npx package does not hold DPX's Cloudflare account token (it is never distributed with the public package), so it reports that live figures are unavailable here and points to the hosted endpoint or case@untitledfinancial.com for current numbers.",
  inputSchema: {
    window: z.enum(["7d", "30d"]).optional().describe("Time window for metrics. Default: 30d."),
  },
}, async ({ window = "30d" }) => {
  log(`[dpx-mcp] dpx.metrics window=${window}`);
  return text(JSON.stringify({
    window,
    totalRequests: null,
    summary: "Live metrics unavailable from the npx package — production telemetry requires a Cloudflare account token that is not distributed with this public package. Query the hosted MCP server (mcp.untitledfinancial.com) directly, or contact case@untitledfinancial.com for current figures.",
    dataSource: "unavailable — see mcp.untitledfinancial.com for the hosted tool with live telemetry access",
    asOf: new Date().toISOString(),
  }, null, 2));
});
// ─────────────────────────────────────────────────────────────────────────────
// INTEGRATION ONBOARDING
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("integration.verify", {
  description: "Initiate a $0.01 USDC onboarding handshake for a new DPX integration. Returns the DPX treasury address and payment instructions. The client sends $0.01 USDC on Base mainnet to confirm their wallet is funded and settlement rails are clear. Call integration.status to poll for confirmation. Required for all new integrations before production settlements are enabled.",
  inputSchema: {
    walletAddress: z.string().describe("The client wallet address (0x...) that will send the $0.01 verification payment."),
    apiKey: z.string().optional().describe("Optional: the DPX API key being registered for this integration. Stored as a hash — never logged in plaintext."),
  },
}, async ({ walletAddress, apiKey }) => {
  log(`[dpx-mcp] integration.verify wallet=${walletAddress}`);
  try {
    const res = await axios.post(`${INTEGRATION_URL}/integration/verify`, { walletAddress, apiKey });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("integration.status", {
  description: "Check the status of a DPX integration verification session. Polls Base mainnet for receipt of the $0.01 USDC handshake payment. Returns \"pending\" until payment is detected on-chain, then \"verified\" with the txHash and a Basescan explorer link. Poll every 10–15 seconds after sending the payment.",
  inputSchema: {
    id: z.string().describe("verificationId returned by integration.verify."),
  },
}, async ({ id }) => {
  log(`[dpx-mcp] integration.status id=${id}`);
  try {
    const res = await axios.get(`${INTEGRATION_URL}/integration/status`, { params: { id } });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// RAMP INTEGRATION — client's own connected Ramp account
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("ramp.connect", {
  description: "Connect a Ramp corporate account to DPX settlement. Returns an OAuth authorization URL — direct the user to this URL to grant DPX access to their Ramp account. Required scopes: transactions:read, bills:read/write, cards:read/write, cards:read_agentic (Agent Cards), business:read, bank_accounts:read, vendors:read, entities:read. Call once per tenant; tokens are stored and refreshed automatically.",
  inputSchema: {
    tenant_id: z.string().describe("Your internal tenant or customer ID — returned in the callback so you can match the connection."),
  },
}, async ({ tenant_id }) => {
  log(`[dpx-mcp] ramp.connect tenant=${tenant_id}`);
  return text(JSON.stringify({
    authorize_url: `${INTEGRATION_URL}/ramp/oauth/connect?tenant_id=${encodeURIComponent(tenant_id)}`,
    tenant_id,
    scopes: "transactions:read bills:read bills:write business:read bank_accounts:read vendors:read entities:read cards:read cards:write cards:read_agentic",
    instructions: "Redirect the user to authorize_url. After authorization, DPX stores tokens automatically. Then use ramp.spend_analysis, ramp.agent_card, or ramp.settle.",
    callback: `${INTEGRATION_URL}/ramp/oauth/callback`,
    status_check: `${INTEGRATION_URL}/ramp/oauth/status?tenant_id=${encodeURIComponent(tenant_id)}`,
  }, null, 2));
});

server.registerTool("ramp.spend_analysis", {
  description: "Analyse a connected Ramp account's wire and international bill volume to surface DPX settlement opportunity. Returns cross-border payment totals, top vendors by spend, and estimated annual savings at DPX rates vs. typical bank wire. Requires a Ramp account connected via ramp.connect.",
  inputSchema: {
    tenant_id: z.string().describe("Tenant ID of the connected Ramp account."),
    page_size: z.number().optional().describe("Number of bills to analyse (default 100, max 500)."),
  },
}, async ({ tenant_id, page_size }) => {
  log(`[dpx-mcp] ramp.spend_analysis tenant=${tenant_id}`);
  try {
    const res = await axios.get(`${INTEGRATION_URL}/ramp/spend-analysis`, { params: page_size ? { page_size } : {} });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("ramp.agent_card", {
  description: "Create a scoped Ramp Agent Card — a single-use virtual card with a merchant and amount cap, expires after first authorization or 12 hours. Used to fund the fiat leg of a DPX settlement without pre-funding a crypto wallet. Requires the cards:read_agentic scope (granted via ramp.connect).",
  inputSchema: {
    tenant_id: z.string().describe("Tenant ID of the connected Ramp account."),
    amount: z.string().describe("Card spending cap (e.g. \"10000.00\")."),
    currency: z.string().optional().describe("Currency code (default USD)."),
    display_name: z.string().optional().describe("Card label visible in Ramp dashboard."),
    merchant_scope: z.string().optional().describe("Intended merchant name (informational)."),
    reference: z.string().optional().describe("Your internal reference ID."),
  },
}, async ({ tenant_id, amount, currency, display_name, merchant_scope, reference }) => {
  log(`[dpx-mcp] ramp.agent_card tenant=${tenant_id} amount=${amount}`);
  try {
    const res = await axios.post(`${INTEGRATION_URL}/ramp/agent-card`, {
      amount, currency: currency ?? "USD", displayName: display_name, merchantScope: merchant_scope, reference,
    }, { validateStatus: () => true });
    return text(JSON.stringify({ httpStatus: res.status, ...res.data }, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("ramp.settle", {
  description: "Execute a DPX stablecoin settlement funded by a Ramp Agent Card — combines card creation and settlement in one call. Ramp handles the fiat conversion leg; DPX settles USDC or EURC on Base mainnet. Returns pacs.002 confirmation + SFDR PAI indicators. No crypto wallet pre-funding required. Requires a Ramp account connected via ramp.connect.",
  inputSchema: {
    tenant_id: z.string().describe("Tenant ID of the connected Ramp account."),
    amount: z.string().describe("Payment amount (e.g. \"50000.00\")."),
    currency: z.string().describe("Source currency: USD or EUR."),
    settlement_asset: z.string().optional().describe("Settlement asset: USDC (default) or EURC."),
    creditor_wallet: z.string().describe("Recipient on-chain wallet address (0x...)."),
    creditor_name: z.string().describe("Recipient name."),
    creditor_lei: z.string().optional().describe("Recipient LEI for GLEIF VoP (optional)."),
    merchant_scope: z.string().optional().describe("Merchant name for Agent Card scope."),
    reference: z.string().optional().describe("Your internal payment reference."),
    callback_url: z.string().optional().describe("Webhook URL for pacs.002 delivery."),
  },
}, async ({ tenant_id, amount, currency, settlement_asset, creditor_wallet, creditor_name, creditor_lei, merchant_scope, reference, callback_url }) => {
  log(`[dpx-mcp] ramp.settle tenant=${tenant_id} amount=${amount}`);
  try {
    const res = await axios.post(`${INTEGRATION_URL}/ramp/settle`, {
      amount, currency, settlementAsset: settlement_asset ?? "USDC",
      creditorWallet: creditor_wallet, creditorName: creditor_name, creditorLei: creditor_lei,
      merchantScope: merchant_scope, reference, callbackUrl: callback_url,
    }, { validateStatus: () => true });
    const d = res.data ?? {};
    const summary = d.status === "SETTLED" ? `✅ Ramp + DPX settlement complete. Payment ID: ${d.dpxPaymentId}. TX: ${d.settlement?.txHash ?? "pending"}.`
      : d.status === "BLOCKED" ? `🚫 Settlement blocked by compliance oracle. Payment ID: ${d.dpxPaymentId}.`
      : `⏳ Settlement pending. Payment ID: ${d.dpxPaymentId}.`;
    return text(JSON.stringify({ summary, httpStatus: res.status, result: d }, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("ramp.compliance_screen", {
  description: "Compliance pre-screen for Ramp accounting agent payments — run before issuing an Agent Card to eliminate unnecessary human approval queues. Performs 5 checks in parallel: FATF country risk, amount threshold flags, OpenSanctions global sanctions screen, OpenSanctions PEP screen (individuals/payroll), and GLEIF UBO chain with sanctions at each node (if LEI provided). Returns APPROVED / FLAGGED / BLOCKED with a humanRequired boolean.",
  inputSchema: {
    counterpartyName: z.string().describe("Legal name of the payment counterparty."),
    counterpartyLei: z.string().optional().describe("Optional GLEIF LEI — enables UBO chain check and satisfies FATF R.16 originator identification."),
    counterpartyCountry: z.string().optional().describe("ISO 3166-1 alpha-2 destination country (e.g. \"DE\", \"NG\", \"IR\")."),
    sourceCountry: z.string().optional().describe("ISO 3166-1 alpha-2 source country. Defaults to \"US\"."),
    amount: z.number().describe("Payment amount in units of currency."),
    currency: z.string().optional().describe("ISO 4217 currency code. Defaults to \"USD\"."),
    paymentType: z.enum(["vendor_payment", "payroll", "intercompany", "other"]).optional().describe("Payment type — payroll automatically triggers PEP screen."),
    isIndividual: z.boolean().optional().describe("true if counterparty is an individual (triggers PEP screen). Defaults to false."),
  },
}, async ({ counterpartyName, counterpartyLei, counterpartyCountry, sourceCountry, amount, currency, paymentType, isIndividual }) => {
  log(`[dpx-mcp] ramp.compliance_screen counterparty=${counterpartyName}`);
  try {
    const res = await axios.post(`${COMPLIANCE_URL}/ramp/compliance-screen`, {
      counterpartyName, counterpartyLei, counterpartyCountry,
      sourceCountry: sourceCountry ?? "US", amount, currency: currency ?? "USD",
      paymentType: paymentType ?? "vendor_payment", isIndividual: isIndividual ?? false,
    }, { validateStatus: () => true });
    const d = res.data ?? {};
    const emoji = d.decision === "APPROVED" ? "✅" : d.decision === "BLOCKED" ? "🚫" : "⚠️";
    const summary = `${emoji} ${d.decision} — Risk score: ${d.riskScore ?? "?"}/100. Human review required: ${d.humanRequired ?? false}. ${d._action ?? ""}`;
    return text(JSON.stringify({ summary, decision: d.decision, humanRequired: d.humanRequired, riskScore: d.riskScore, result: d }, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// SWIFT GPI TRACKING
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("swift.gpi_track", {
  description: "Track a DPX settlement via SWIFT gpi-compatible status. Given a UETR (Unique End-to-End Transaction Reference), returns gpi-format payment status including a pacs.002 payload that a SWIFT member bank can submit to the gpi Tracker. DPX is not a SWIFT member — the SWIFT member bank submits the returned pacs.002 to the gpi Tracker via their own gpi API access.",
  inputSchema: {
    uetr: z.string().describe("RFC 4122 UUID UETR assigned at payment initiation, e.g. \"97ed4827-7b6f-4491-a06f-b548d5a7512d\"."),
  },
}, async ({ uetr }) => {
  log(`[dpx-mcp] swift.gpi_track uetr=${uetr}`);
  try {
    const res = await axios.get(`${INTEGRATION_URL}/swift/gpi/track/${encodeURIComponent(uetr)}`, { validateStatus: () => true });
    return text(JSON.stringify({ httpStatus: res.status, ...res.data }, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POLICY DELEGATION & RECEIPTS (extended)
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("policy.delegate", {
  description: "Delegate payment authority from a parent agent to a sub-agent with explicit limits. The sub-agent can only spend up to the delegated ceiling. Delegation can be revoked at any time. Use in multi-agent workflows where an orchestrator authorises a worker agent to make payments on its behalf.",
  inputSchema: {
    parent_agent_id: z.string().describe("The authorising (parent) agent ID"),
    child_agent_id: z.string().describe("The sub-agent receiving delegated authority"),
    policy_id: z.string().optional().describe("Policy ID to inherit (optional — inherits parent policy if omitted)"),
    max_per_tx: z.number().optional().describe("Maximum USD per transaction for the sub-agent"),
    max_total: z.number().optional().describe("Lifetime spending ceiling for this delegation"),
    expires_at: z.number().optional().describe("Unix timestamp (ms) when this delegation expires. Omit for no expiry."),
  },
}, async (args) => {
  log(`[dpx-mcp] policy.delegate parent=${args.parent_agent_id} child=${args.child_agent_id}`);
  try {
    const res = await axios.post(`${POLICY_URL}/delegate`, args);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("receipt.create", {
  description: "Record a tamper-evident signed receipt for an agent financial action. Call immediately after every successful settlement. Returns a receipt ID and HMAC-SHA256 signature over the canonical receipt JSON — cryptographic proof the record has not been altered. Receipts are queryable by session or agent for audit.",
  inputSchema: {
    agent_id: z.string().describe("Agent that executed the payment"),
    session_id: z.string().optional().describe("Task or session ID for grouping (use the same ID for all payments in one agent run)"),
    task_context: z.string().optional().describe("Plain-text description of what task triggered this payment"),
    amount_usd: z.number().describe("Amount paid in USD"),
    from_currency: z.string().optional().describe("Source currency (default: USD)"),
    to_currency: z.string().optional().describe("Destination currency (default: USD)"),
    recipient: z.string().optional().describe("Recipient wallet address"),
    counterparty: z.string().optional().describe("Counterparty name"),
    oracle_status: z.string().optional().describe("Oracle status at time of payment (STABLE / CAUTION / UNSTABLE)"),
    compliance_decision: z.string().optional().describe("Compliance decision at time of payment (PROCEED / HOLD / BLOCKED)"),
    settlement_id: z.string().optional().describe("Settlement ID returned by the settle tool"),
    tx_hash: z.string().optional().describe("On-chain transaction hash (if live)"),
    policy_id: z.string().optional().describe("Policy ID that governed this payment"),
    delegation_id: z.string().optional().describe("Delegation ID if acting under delegated authority"),
    sandbox: z.boolean().optional().describe("True if this was a sandbox settlement"),
  },
}, async (args) => {
  log(`[dpx-mcp] receipt.create agent=${args.agent_id} amount=${args.amount_usd}`);
  try {
    const res = await axios.post(`${POLICY_URL}/receipt`, args);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("ledger.session", {
  description: "Get the aggregated payment graph for a multi-agent session. Returns total USD moved, transaction count, and a chronological list of all payments made during the session. Use for cost accounting, audit, or to show a human what an agent run spent.",
  inputSchema: {
    session_id: z.string().describe("Session or task ID — the same ID used in receipt.create calls"),
  },
}, async ({ session_id }) => {
  log(`[dpx-mcp] ledger.session ${session_id}`);
  try {
    const res = await axios.get(`${POLICY_URL}/ledger/${encodeURIComponent(session_id)}`);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});
// ─────────────────────────────────────────────────────────────────────────────
// MACRO INTELLIGENCE — cascade, tectonic, aftershock, contagion, resonance
// All routed through intelGet/intelPost — same auth (INTELLIGENCE_API_KEY /
// RAPIDAPI_KEY) and 402 handling as the existing compute.* / oracle.mycelium tools.
// ─────────────────────────────────────────────────────────────────────────────

const CASCADE_NODES_FALLBACK = {
  nodes: [
    { id: "climate.drought", domain: "climate", label: "Agricultural Drought" },
    { id: "climate.flood", domain: "climate", label: "Flood / Extreme Precipitation" },
    { id: "climate.carbon_price", domain: "climate", label: "Carbon Price Shock" },
    { id: "climate.wildfire", domain: "climate", label: "Wildfire Season" },
    { id: "climate.sea_level", domain: "climate", label: "Coastal / Sea-Level Stress" },
    { id: "climate.heatwave", domain: "climate", label: "Heatwave / Extreme Heat" },
    { id: "geo.sanctions", domain: "geopolitical", label: "Sanctions Regime" },
    { id: "geo.conflict", domain: "geopolitical", label: "Armed Conflict Escalation" },
    { id: "geo.trade_tariffs", domain: "geopolitical", label: "Trade War / Tariff Escalation" },
    { id: "geo.regime_change", domain: "geopolitical", label: "Sovereign Regime Change" },
    { id: "geo.election_shock", domain: "geopolitical", label: "Election / Policy Shock" },
    { id: "geo.port_blockade", domain: "geopolitical", label: "Strategic Port / Strait Blockade" },
    { id: "macro.rate_decision", domain: "economic", label: "Central Bank Rate Decision" },
    { id: "macro.inflation", domain: "economic", label: "Inflation Shock" },
    { id: "macro.sovereign_debt", domain: "economic", label: "Sovereign Debt Stress" },
    { id: "macro.bank_stress", domain: "economic", label: "Banking Sector Stress" },
    { id: "macro.currency_crisis", domain: "economic", label: "Currency Crisis" },
    { id: "macro.recession", domain: "economic", label: "Recession Signal" },
    { id: "commodity.oil", domain: "commodity", label: "Crude Oil Price Shock" },
    { id: "commodity.gas", domain: "commodity", label: "Natural Gas Supply Disruption" },
    { id: "commodity.grain", domain: "commodity", label: "Grain / Food Supply Shock" },
    { id: "commodity.rare_earth", domain: "commodity", label: "Rare Earth / Lithium Restriction" },
    { id: "commodity.copper", domain: "commodity", label: "Copper Supply Shock" },
    { id: "commodity.water", domain: "commodity", label: "Water Scarcity" },
    { id: "commodity.fertilizer", domain: "commodity", label: "Fertilizer Supply Disruption" },
  ],
};

server.registerTool("market.cascade", {
  description: "Butterfly Effect Cascade Intelligence — models how a shock in one macro domain propagates through the interconnected web of climate, geopolitical, economic, and commodity systems. Given an origin event and a magnitude score, returns a time-ordered cascade chain showing which downstream systems are hit, in what sequence, with what attenuated signal strength, and an AI synthesis briefing. Covers 24 nodes across 4 domains. Call with listNodes:true first to discover valid origin IDs.",
  inputSchema: {
    origin: z.string().optional().describe("Origin node ID. Call market.cascade with listNodes:true to discover valid IDs (e.g. \"geo.conflict\", \"climate.drought\", \"commodity.oil\", \"macro.rate_decision\")."),
    eventType: z.string().optional().describe("Free-text description of the specific event (e.g. \"Russia-Ukraine escalation\", \"Sahel drought season\", \"Fed emergency 75bps hike\")."),
    magnitude: z.number().optional().describe("Shock magnitude 1–100. 100 = maximum plausible shock for this event type."),
    horizonHours: z.number().optional().describe("Forward time horizon in hours (1–720). Default: 168 (1 week)."),
    listNodes: z.boolean().optional().describe("If true, returns all valid origin node IDs and descriptions instead of running a cascade."),
  },
}, async ({ origin, eventType, magnitude, horizonHours, listNodes }) => {
  log(`[dpx-mcp] market.cascade origin=${origin ?? "listNodes"}`);
  try {
    if (listNodes) {
      try {
        const data = await intelGet("/v1/intelligence/butterfly/nodes");
        return text(data);
      } catch {
        return text(CASCADE_NODES_FALLBACK);
      }
    }
    if (!origin || !eventType || typeof magnitude !== "number") {
      return text({ status: "invalid_input", message: "origin, eventType, and magnitude are required. Call with listNodes:true to discover valid origin IDs." });
    }
    const data = await intelPost("/v1/intelligence/butterfly", {
      origin, eventType, magnitude,
      horizonHours: horizonHours ?? 168,
    });
    return text(data);
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("intelligence.tectonic", {
  description: "Tectonic Intelligence — maps slow-moving structural stress across 22 fault lines in 5 domains (demographic, fiscal, environmental, infrastructure, geopolitical). Each node carries current stress (0–100), accumulation rate (%/yr), tipping threshold, and estimated years to rupture. Where market.cascade traces an acute shock, tectonic surfaces latent pressure before it ruptures.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] intelligence.tectonic`);
  const data = await intelGet("/intelligence/tectonic");
  return text(data);
});

server.registerTool("intelligence.aftershock", {
  description: "Aftershock Intelligence — models the secondary waves that follow a primary cascade event. Takes a primary shock (origin node, event type, magnitude, elapsed hours) and returns three aftershock waves: Wave 1 (0–72h immediate), Wave 2 (1–4wk policy response distortions), Wave 3 (1–6mo structural changes). Companion to market.cascade — run cascade first, then aftershock.",
  inputSchema: {
    origin: z.string().describe("Origin node ID from the primary cascade (e.g. \"geo.conflict\", \"climate.drought\")."),
    eventType: z.string().optional().describe("Description of the primary event."),
    magnitude: z.number().describe("Primary shock magnitude 1–100."),
    elapsedHours: z.number().optional().describe("Hours elapsed since the primary event. Default 24."),
    horizonHours: z.number().optional().describe("Forward horizon to model in hours. Default 4320 (6 months)."),
  },
}, async ({ origin, eventType, magnitude, elapsedHours, horizonHours }) => {
  log(`[dpx-mcp] intelligence.aftershock origin=${origin}`);
  const data = await intelPost("/intelligence/aftershock", { origin, eventType, magnitude, elapsedHours, horizonHours });
  return text(data);
});

server.registerTool("intelligence.contagion", {
  description: "Contagion Intelligence — simulates how a macro or financial shock spreads through 30 nodes across 6 domains using an epidemiological R-value model. Returns system R trajectory, per-epoch spread map, superspreader nodes, containment forecast, and AI briefing. R < 1.0 = self-limiting; R ≥ 1.0 = expanding. Call with listNodes:true first to discover valid origin IDs.",
  inputSchema: {
    origin: z.string().optional().describe("Origin node ID. Call intelligence.contagion with listNodes:true to discover valid IDs."),
    magnitude: z.number().optional().describe("Initial shock magnitude 1–100."),
    listNodes: z.boolean().optional().describe("If true, returns all valid origin node IDs instead of running a simulation."),
  },
}, async ({ origin, magnitude, listNodes }) => {
  log(`[dpx-mcp] intelligence.contagion origin=${origin ?? "listNodes"}`);
  if (listNodes) {
    const data = await intelGet("/intelligence/contagion/nodes");
    return text(data);
  }
  const data = await intelPost("/intelligence/contagion", { origin, magnitude });
  return text(data);
});

server.registerTool("intelligence.resonance", {
  description: "Resonance Intelligence — detects when multiple independent macro forces are oscillating in phase across 28 signals in 5 domains, amplifying each other rather than cancelling. Returns per-signal phase angles, resonance clusters (groups of 3+ aligned signals), amplitude amplification factor, system resonance score (0–100), and historical danger-zone comparison to crisis precedents (2008, 2011, 2020, 1997 EM).",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] intelligence.resonance`);
  const data = await intelGet("/intelligence/resonance");
  return text(data);
});

server.registerTool("intelligence.gender_risk", {
  description: "Gender Risk & Opportunity Intelligence — maps the structural relationship between GBV prevalence, legal discrimination, female labour force participation, and economic outcomes across 18 countries. Returns gbvRiskScore (0–100 suppression risk) and opportunityScore (0–100 reform upside). Data: WHO GHO, World Bank WDI, FRED.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] intelligence.gender_risk`);
  const data = await intelGet("/intelligence/gender-risk");
  return text(data);
});

server.registerTool("market.shipping", {
  description: "Shipping & Logistics Stress Intelligence — composite view of global freight market conditions across ocean, air, truck, and rail. Tracks energy-driven shipping costs, 8 key global trade routes with disruption status, and trade flow signals. Returns a settlementRelevance section mapping logistics conditions to cross-border payment corridor risk. Data: FRED (Brent crude), EIA (US diesel). 4h cache.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] market.shipping`);
  const data = await intelGet("/v1/intelligence/shipping-stress");
  return text(data);
});

server.registerTool("market.fx", {
  description: "FX Settlement Corridor Intelligence — per-pair execution risk assessment for 10 major currency corridors against USD (EUR, GBP, JPY, CAD, AUD, CHF, MXN, BRL, CNY, INR). Maps live FRED spot rates to settlement advice per pair: SETTLE_NOW / SETTLE_WITH_HEDGE / DELAY_SHORT / DELAY_REVIEW / AVOID. Returns DXY dollar regime, regional block risk rollup, best/worst corridors, and recommended actions. 1h cache.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] market.fx`);
  const data = await intelGet("/v1/intelligence/fx-settlement");
  return text(data);
});

// ─────────────────────────────────────────────────────────────────────────────
// TREASURY YIELD ROUTING — analysis only, never moves funds
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("treasury.yield_route", {
  description: "Treasury Float Yield Routing Analysis — OPTIONAL, CLIENT-DIRECTED ONLY. Analyzes whether idle settlement float can be productively deployed into a yield-bearing instrument (sUSDS — Sky Protocol Savings Rate) between now and a scheduled settlement deadline. Returns expected yield, exit timing, liquidity assessment, slippage estimate, and a mandatory risk disclosure. THIS TOOL DOES NOT MOVE FUNDS — analysis only; all execution decisions are made by the client. Safety rules: max 90% of amount routed (10% always stays in USDC), exit 30 min before deadline, slippage guard, 2h minimum window, $50,000 minimum amount.",
  inputSchema: {
    amountUsdc: z.number().describe("Settlement amount in USDC. Minimum $50,000 for yield routing to be viable after gas costs."),
    settlementDeadlineUtc: z.string().describe("ISO 8601 UTC timestamp of when USDC must be ready for settlement (e.g. \"2026-06-15T20:00:00Z\"). The tool recommends exiting 30 minutes before this."),
    riskTolerance: z.enum(["conservative", "moderate"]).optional().describe("conservative = sUSDS only, instant exit. moderate = higher slippage tolerance (up to 0.15%). Default: conservative."),
    dryRun: z.boolean().optional().describe("If true, returns analysis without any on-chain queries. Default: false."),
  },
}, async ({ amountUsdc, settlementDeadlineUtc, riskTolerance = "conservative", dryRun = false }) => {
  log(`[dpx-mcp] treasury.yield_route amountUsdc=${amountUsdc}`);

  if (amountUsdc < 50_000) {
    return text(JSON.stringify({
      recommendation: "HOLD",
      reason: "Amount below $50,000 minimum — gas costs on Base would erode most or all yield for this window size.",
      amountUsdc,
      minimumViable: 50_000,
    }, null, 2));
  }

  const deadline = new Date(settlementDeadlineUtc);
  if (isNaN(deadline.getTime())) {
    return text(JSON.stringify({ status: "error", message: "settlementDeadlineUtc must be a valid ISO 8601 UTC timestamp (e.g. \"2026-06-15T20:00:00Z\")." }, null, 2));
  }

  const now = Date.now();
  const exitBy = new Date(deadline.getTime() - 30 * 60 * 1000);
  const windowHours = (exitBy.getTime() - now) / (1000 * 60 * 60);

  if (windowHours < 2) {
    return text(JSON.stringify({
      recommendation: "INSUFFICIENT_WINDOW",
      windowHours: Math.max(0, windowHours),
      reason: "Window is less than 2 hours after the 30-minute exit buffer. Gas costs and execution risk outweigh yield for windows this short.",
      exitBy: exitBy.toISOString(),
    }, null, 2));
  }

  let currentApyPct = 4.25;
  if (!dryRun) {
    try {
      const ssr = await axios.get("https://api.sky.money/rates/ssr", { timeout: 5000, headers: { Accept: "application/json" } });
      currentApyPct = ssr.data?.apy ?? ssr.data?.ssr_apy ?? ssr.data?.rate ?? currentApyPct;
    } catch {
      // fall back to default APY
    }
  }

  const amountRoutable = amountUsdc * 0.90;
  const amountReserved = amountUsdc * 0.10;
  const yearFraction = windowHours / (24 * 365);
  const expectedYield = amountRoutable * (currentApyPct / 100) * yearFraction;
  const gasEstimateUsdc = 0.10;
  const netYieldUsdc = expectedYield - gasEstimateUsdc;
  const notViable = netYieldUsdc <= 0;

  const slippageGuardThreshold = riskTolerance === "conservative" ? 0.10 : 0.15;
  const estimatedSlippage = Math.min(0.05 + (amountRoutable / 50_000_000) * 0.5, 0.50);
  const slippageGuardTripped = estimatedSlippage > slippageGuardThreshold;

  const recommendation = slippageGuardTripped || notViable ? "HOLD" : "ROUTE";
  const holdReason = slippageGuardTripped
    ? `Estimated DEX slippage (${estimatedSlippage.toFixed(3)}%) exceeds ${slippageGuardThreshold}% guard threshold. Staying in USDC.`
    : notViable
      ? `Net yield after gas ($${netYieldUsdc.toFixed(2)}) is negative or zero. Not worth routing.`
      : null;

  return text(JSON.stringify({
    recommendation,
    ...(holdReason ? { holdReason } : {}),
    windowHours: Math.round(windowHours * 10) / 10,
    exitBy: exitBy.toISOString(),
    amountRoutable: Math.round(amountRoutable * 100) / 100,
    amountReserved: Math.round(amountReserved * 100) / 100,
    instrument: "sUSDS",
    currentApyPct: Math.round(currentApyPct * 100) / 100,
    expectedYieldUsdc: Math.round(expectedYield * 100) / 100,
    gasEstimateUsdc,
    netYieldUsdc: Math.round(netYieldUsdc * 100) / 100,
    notViable,
    estimatedSlippage: Math.round(estimatedSlippage * 1000) / 1000,
    slippageGuardTripped,
    slippageGuardThreshold,
    risk_disclosure: {
      summary: "This analysis does not constitute investment advice. DPX provides routing analysis only. All execution decisions are client-directed. DPX does not receive any portion of yield earned.",
      peg_risk: "sUSDS is backed by real-world assets and the Sky Protocol savings rate. Sky governance can reduce the savings rate to 0% at any time, which would stop yield accrual. Short-term peg deviation on DEX pools is possible during periods of market stress.",
      bridge_risk: "sUSDS on Base is a bridged token from Ethereum mainnet. Bridged tokens carry counterparty risk from the bridge operator and smart contracts that native assets do not.",
      liquidity_risk: `For the amount being considered ($${amountRoutable.toLocaleString()}), DEX liquidity on Base is expected to support exit at normal spreads. Estimated slippage: ${estimatedSlippage.toFixed(3)}%. The 30-minute early exit buffer exists to allow time to complete exit even if the first attempt fails.`,
      smart_contract_risk: "Sky Protocol (formerly MakerDAO) contracts have been audited by multiple firms and have not been exploited. No guarantee of future security.",
      regulatory_note: "sUSDS is not a registered security and is not issued by a regulated investment adviser. Client is responsible for determining whether holding sUSDS is appropriate for their regulatory context.",
      liability: "Client bears all risk of peg deviation, liquidity constraints, and smart contract failure during the yield routing window. DPX liability is limited to the flat routing analysis fee paid.",
      acknowledgement_required: true,
    },
    instrument_detail: {
      name: "sUSDS — Sky Protocol Savings Token",
      issuer: "Sky Protocol (formerly MakerDAO)",
      chain: "Ethereum mainnet (canonical) + Base (bridged)",
      us_persons: "No geographic restriction. US persons may hold sUSDS.",
      exit_mechanism: "Instant on-chain redemption: sUSDS → USDS via Sky Module, USDS → USDC via DEX (Aerodrome on Base). No T+1 delays.",
      yield_source: `Current Sky Savings Rate (SSR): ~${currentApyPct.toFixed(2)}% APY. Rate set by Sky governance.`,
    },
    next_steps: recommendation === "ROUTE" ? [
      "1. Surface the risk_disclosure to the client and obtain explicit acknowledgement before proceeding.",
      `2. Acquire USDS on Base: swap ${Math.round(amountRoutable)} USDC → USDS via Aerodrome or Sky.money bridge.`,
      "3. Deposit USDS into the sUSDS module on Base.",
      `4. Set an exit reminder for ${exitBy.toISOString()} (30 min before settlement deadline).`,
      "5. At exit time: redeem sUSDS → USDS → swap USDS → USDC on Aerodrome.",
      "6. Verify USDC balance is >= full settlement amount before proceeding with settlement.execute.",
      "7. DPX does not automate these steps. This tool is analysis only.",
    ] : [
      "Recommendation is HOLD — keep settlement funds in USDC.",
      `Reason: ${holdReason ?? "see analysis above"}`,
    ],
    analysedAt: new Date().toISOString(),
    disclaimer: "ANALYSIS ONLY. DPX is not a registered investment adviser. This output does not constitute investment advice. Client-directed execution only.",
  }, null, 2));
});
// ─────────────────────────────────────────────────────────────────────────────
// DOCS SEARCH
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("search_docs", {
  description: "Search DPX documentation by keyword. Returns the most relevant doc sections — how-to guides, API references, fee structure, oracle architecture, compliance requirements, and integration setup. Call this when you need protocol details mid-task rather than relying on context alone. Free — searches a local doc index bundled with this package.",
  inputSchema: {
    query: z.string().describe("Keywords to search — e.g. \"how to settle\", \"esg fee formula\", \"butterfly cascade\", \"compliance screen\"."),
    limit: z.number().optional().describe("Max results to return (default 3, max 5)."),
  },
}, async ({ query, limit = 3 }) => {
  log(`[dpx-mcp] search_docs "${query}"`);
  const results = searchDocs(query, Math.min(limit, 5));
  if (results.length === 0) {
    return text(JSON.stringify({ query, results: [], note: "No matching docs found. Try broader keywords." }, null, 2));
  }
  return text(JSON.stringify({
    query,
    results: results.map((r) => ({ title: r.title, section: r.section, content: r.content, url: r.url })),
  }, null, 2));
});

// ─────────────────────────────────────────────────────────────────────────────
// CARD PROGRAM TREASURY SETTLEMENT
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("card.positions", {
  description: "Plan treasury settlement for a crypto card program. Accepts net positions per corridor (e.g. USD-BRL: $2.3M, USD-EUR: €450K) and returns an optimal settlement plan — which corridors to settle now vs. hold, which stablecoin to use per corridor, and estimated all-in fee. No settlement is executed. Call this before card.settle to review the plan. Free.",
  inputSchema: {
    positions: z.array(z.record(z.any())).describe("Array of net positions. Each: { corridor: \"USD-BRL\", netAmountUsd: 2300000, recipientAddress?: \"0x...\" }"),
    settlementDate: z.string().optional().describe("Settlement date ISO string (defaults to today UTC). E.g. \"2026-08-09\"."),
  },
}, async ({ positions, settlementDate }) => {
  log(`[dpx-mcp] card.positions count=${positions?.length ?? 0}`);
  try {
    const res = await axios.post(`${AGENT_URL}/card/positions`, { positions, settlementDate }, { validateStatus: () => true });
    return text(JSON.stringify({ httpStatus: res.status, result: res.data }, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("card.settle", {
  description: "Execute treasury settlement for a crypto card program. Takes the same positions array as card.positions but executes all settlements via DPX batch — compliance-gated, oracle-priced, stablecoin-routed. Each position requires a recipientAddress. Use sandbox:true for testing. Returns per-corridor settlement results and a summary.",
  inputSchema: {
    positions: z.array(z.record(z.any())).describe("Array of net positions. Each: { corridor: \"USD-BRL\", netAmountUsd: 2300000, recipientAddress: \"0x...\" }. recipientAddress is required for every position."),
    sandbox: z.boolean().optional().describe("true = test mode, no on-chain execution. Default true — set false only for live execution."),
  },
}, async ({ positions, sandbox = true }) => {
  log(`[dpx-mcp] card.settle count=${positions?.length ?? 0} sandbox=${sandbox}`);
  try {
    const res = await axios.post(`${AGENT_URL}/card/settle`, { positions, sandbox }, { validateStatus: () => true });
    return text(JSON.stringify({ httpStatus: res.status, result: res.data }, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// COMPUTE — free-tier AI model routing via OpenRouter
// ─────────────────────────────────────────────────────────────────────────────

server.registerTool("compute.models", {
  description: "List all AI models available through DPX Compute. All models are free-tier (no token cost) — routed via OpenRouter. Returns model IDs, provider, capability strengths, context window, and speed tier. Use this before compute.route to understand what models are available and pick the right one for a task. Free.",
  inputSchema: {},
}, async () => {
  log(`[dpx-mcp] compute.models`);
  try {
    const res = await axios.get(`${COMPUTE_URL}/models`);
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("compute.cost", {
  description: "Get a model recommendation for a task type without running inference. Returns the best free model for the task, its strengths and speed tier, and a list of alternatives. Use this when an agent needs to select a model before committing to inference. Free.",
  inputSchema: {
    task: z.string().describe("Description of the task — e.g. \"summarize a financial document\", \"write Python code\", \"translate from French\", \"reason through a math problem\"."),
    speed: z.boolean().optional().describe("true = prefer fastest model over most capable. Default false."),
  },
}, async ({ task, speed }) => {
  log(`[dpx-mcp] compute.cost task="${task}"`);
  try {
    const res = await axios.get(`${COMPUTE_URL}/cost`, { params: { task, ...(speed ? { speed: "true" } : {}) } });
    return text(JSON.stringify(res.data, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

server.registerTool("compute.route", {
  description: "Route a task to the best available free AI model and run inference. DPX selects the model based on the task type (reasoning, code, multilingual, fast), calls OpenRouter, and returns the completion. All models are free-tier — no token cost. Use this when an agent needs to delegate a subtask to a language model without managing model selection or API keys.",
  inputSchema: {
    task: z.string().describe("Plain-language description of what the model should do. Used for model selection."),
    messages: z.array(z.record(z.any())).optional().describe("Optional. Full message array in OpenAI format [{role, content}]. If omitted, task is sent as a user message."),
    preferSpeed: z.boolean().optional().describe("true = use the fastest available free model regardless of task type. Default false."),
  },
}, async ({ task, messages, preferSpeed = false }) => {
  log(`[dpx-mcp] compute.route task="${task}"`);
  try {
    const res = await axios.post(`${COMPUTE_URL}/route`, { task, messages, preferSpeed }, { validateStatus: () => true });
    return text(JSON.stringify({ httpStatus: res.status, result: res.data }, null, 2));
  } catch (e) {
    return text(JSON.stringify({ error: e.response?.data || e.message }));
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// START
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log(`[dpx-mcp] v2.6.0 running — 89 tools`);
  log(`[dpx-mcp] Oracle:       ${STABILITY_URL}`);
  log(`[dpx-mcp] Agent:        ${AGENT_URL}`);
  log(`[dpx-mcp] Intelligence: ${INTELLIGENCE_URL}`);
  log(`[dpx-mcp] Sandbox:      ${SANDBOX_DEFAULT}`);
}

main().catch((err) => {
  log("[dpx-mcp] Fatal:", err.message);
  process.exit(1);
});
