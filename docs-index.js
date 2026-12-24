// DPX Docs Index — static knowledge base for search_docs tool
// Ported from dpx-mcp-remote/src/docs-index.ts to keep the npx package's
// search_docs tool self-contained (no dependency on the remote Worker).
// Keep in sync with dpx-mcp-remote/src/docs-index.ts when that file changes.

export const DOCS = [
  {
    title:   'Agent Quick Start — full settlement loop',
    section: 'Getting Started',
    content: `Any AI agent can complete a full DPX settlement in 5 steps with no API key:
1. GET /manifest — discover capabilities, contract addresses, supported assets (USDC, EURC, USDT)
2. GET /quote?amountUsd=&hasFx=&esgScore= — binding fee quote, valid 300 seconds. Returns quoteId.
3. GET /reliability — confirm oracle is STABLE before executing. Hold if CAUTION or UNSTABLE.
4. Pay x402 — optional intelligence gate. $0.001 USDC on Base authorizes the oracle signal.
5. POST /settle — execute with { quoteId, amount, senderLei, recipientLei, sandbox: false }

No onboarding. No API key for discovery and sandbox. x402 USDC payment required for live settlements.
Sandbox is available immediately: set "sandbox": true in the settle body.
Entry point: agent.untitledfinancial.com/manifest`,
    keywords: ['quickstart', 'quick start', 'start', 'how to settle', 'settlement loop', 'first settlement', 'discover', 'manifest', 'steps', 'getting started', 'begin', 'agent'],
    url: 'https://docs.untitledfinancial.com/agent-quickstart',
  },
  {
    title:   'x402 payment protocol',
    section: 'Protocol',
    content: `DPX uses HTTP 402 (Payment Required) for pay-per-call intelligence endpoints.
How it works:
1. Agent calls an intelligence endpoint (e.g. GET /v1/intelligence/macro-stress)
2. Server returns HTTP 402 with payment details: amount (in USDC atomic units), payTo address, chainId (eip155:8453), nonce
3. Agent signs an EIP-3009 transferWithAuthorization and includes it in the X-PAYMENT header
4. Server verifies via Coinbase CDP Facilitator, then returns the intelligence data

Supported on: intelligence.untitledfinancial.com, mcp.untitledfinancial.com (per-tool pricing on the hosted Worker — this npx package does not implement x402 itself; set INTELLIGENCE_API_KEY or RAPIDAPI_KEY for gated intelligence endpoints instead)
x402 npm client: @x402/fetch — wraps fetch() to handle 402 responses automatically`,
    keywords: ['x402', 'payment', 'pay per call', 'micropayment', '402', 'http 402', 'usdc', 'base', 'eip-3009', 'transferWithAuthorization', 'facilitator', 'coinbase'],
    url: 'https://docs.untitledfinancial.com/integrations/x402',
  },
  {
    title:   'Stability Oracle — 11-layer architecture',
    section: 'Protocol',
    content: `The DPX Stability Oracle v9.0 monitors global conditions and gates every settlement.
11 independent signal-gathering layers, fetched in parallel (indexed 0–10):
0. Climate & Environmental — NOAA, ERA5, USGS seismic, drought/flood/wildfire
1. Commodities & Energy — WTI oil, natural gas, gold, wheat, corn, copper (FRED)
2. Macroeconomic — Fed funds, CPI, M2, yield curve, ECB, BOE (FRED + BEA)
3. Currency & FX — major pairs, EM corridors, peg deviation (Alpha Vantage)
4. Basket Verification — multi-currency stability cross-check
5. Infrastructure Weak Spots — supply chain stress, chokepoints
6. War & Conflict — ACLED conflict data
7. Bond Yields & Yield Curve — inversion signals, term premium
8. Geopolitical Risk
9. Capital Flows
10. USD Structural Health — DXY, reserve status indicators

Downstream of these 11 layers, 5 synchronous synthesis stages (Tech Supply Chain, Cross-Body Integration, Macro Signals, Predictive Signals, Recommendation Engine) plus an optional AI reasoning pass combine their outputs — these consume the layers' data and are not counted as independent signal layers themselves.

Output per API call: signal (STABLE/CAUTION/UNSTABLE), score (0–100), AI reasoning, confidence, 30–90d outlook.
Update cycle: hourly. Adaptive layer recalibrates signal weights weekly from prediction ledger accuracy.
Endpoint: stability.untitledfinancial.com/reliability`,
    keywords: ['stability oracle', 'oracle', 'signal', 'stable', 'caution', 'unstable', 'layers', 'climate', 'macro', 'fx', 'yield curve', 'geopolitical', 'score', 'confidence', 'reliability', 'conditions'],
    url: 'https://docs.untitledfinancial.com/protocol/stability-oracle',
  },
  {
    title:   'ESG Oracle — scoring, fees, impact redistribution',
    section: 'Protocol',
    content: `The DPX ESG Oracle scores every counterparty at settlement time across 3 pillars: Environmental, Social, Governance.
Score range: 0–100. Higher score = lower ESG fee = better settlement economics.
Data sources: SEC EDGAR, OSHA, BLS SOII, EU E-PRTR, ESMA, World Bank WGI, GLEIF.
100% of ESG fees redistributed in real time to sector-specific impact programs — not absorbed by DPX.
Tools: esg.score (wallet-based), esg.lookup (name/domain/ticker → LEI resolved), esg.batch (up to 50 entities), esg.portfolio (up to 200 entities), esg.trend (historical trajectory), esg.watch (webhook on threshold crossing).
SFDR/CSRD compliance: PAI indicators per transaction, Article 8/9 flags, audit trail included.`,
    keywords: ['esg', 'esg score', 'esg fee', 'environmental', 'social', 'governance', 'sustainability', 'sfdr', 'csrd', 'impact', 'redistribution', 'score', 'lei', 'counterparty', 'esg.lookup', 'esg.batch', 'esg.portfolio', 'esg.trend', 'esg.watch'],
    url: 'https://docs.untitledfinancial.com/protocol/esg-oracle',
  },
  {
    title:   'Compliance Oracle — AML, sanctions, FATF R16',
    section: 'Protocol',
    content: `The DPX Compliance Oracle runs before every settlement. No human review queues.
Sanctions screening — OpenSanctions consolidated list (OFAC SDN, EU, UN, UK OFSI).
PEP screening (compliance.pep_screen) — Politically Exposed Persons via OpenSanctions.
UBO chain tracing (compliance.ubo_chain) — GLEIF relationship records, up to 3 levels deep, sanctions-screened at every node.
KYA — Know Your Agent (agent.kya_register, agent.kya_verify, agent.mandate_create) — three-tier agent identity model: ANONYMOUS, REGISTERED (self-attested), VERIFIED (GLEIF LEI confirmed).
FATF R16 travel rule: originator/beneficiary data embedded in every transaction record.
Regulatory calendar: compliance.regulatory_calendar for MiCA/SFDR/CSRD/GENIUS Act/FATF deadlines.
Endpoint: compliance.untitledfinancial.com`,
    keywords: ['compliance', 'aml', 'sanctions', 'kyc', 'fatf', 'r16', 'travel rule', 'gleif', 'ubo', 'pep', 'ofac', 'screening', 'opensanctions', 'kya', 'know your agent', 'mandate'],
    url: 'https://docs.untitledfinancial.com/api/compliance-oracle',
  },
  {
    title:   'MCP server — setup and tool list',
    section: 'Integrations',
    content: `DPX MCP server, two ways to connect:
1. Hosted (all tools, x402 or Bearer-token gated): mcp.untitledfinancial.com/mcp
2. npx package (this one — free, no auth, calls DPX backend services directly): npx @untitledfinancial/dpx-mcp

Key tool namespaces: protocol.*, settlement.*, compliance.*, esg.*, oracle.*, intelligence.*, market.*, forecast.*, ramp.*, fx.*, agent.* (KYA), policy.*, invoice.*, card.*, compute.*, treasury.*, swift.*, search_docs.
Listed on: Anthropic official registry, Smithery, mcp.so, npm`,
    keywords: ['mcp', 'tools', 'tool list', 'claude desktop', 'cursor', 'install', 'setup', 'configure', 'server', 'npx', 'model context protocol', 'tool names', 'namespace'],
    url: 'https://docs.untitledfinancial.com/integrations/mcp',
  },
  {
    title:   'Butterfly cascade & macro intelligence signals',
    section: 'Intelligence',
    content: `Macro intelligence signals model how shocks propagate across climate, geopolitical, economic, and commodity systems.
market.cascade (Butterfly) — acute shock propagation across 24 nodes in 4 domains. Call with listNodes:true first to discover valid origin IDs.
intelligence.aftershock — secondary waves following a primary cascade (0–72h, 1–4wk, 1–6mo).
intelligence.contagion — epidemiological R-value spread model across 30 nodes in 6 domains.
intelligence.resonance — detects multiple macro forces oscillating in phase (amplification, not cancellation).
intelligence.tectonic — slow-moving structural stress across 22 fault lines (demographic, fiscal, environmental, infrastructure, geopolitical).
intelligence.gender_risk — GBV prevalence / legal discrimination / labour force participation → sovereign risk premium mapping.
Subscriptions: intelligence.subscribe registers a webhook fired on threshold crossing (edge-triggered, checked hourly).`,
    keywords: ['butterfly', 'cascade', 'propagation', 'aftershock', 'resonance', 'contagion', 'tectonic', 'gender risk', 'climate cascade', 'signal', 'webhook', 'subscribe', 'macro intelligence'],
    url: 'https://docs.untitledfinancial.com/api/intelligence',
  },
  {
    title:   'Ramp corporate spend integration',
    section: 'Integrations',
    content: `DPX integrates with Ramp to fund the fiat leg of cross-border settlements using Ramp Agent Cards — the client's own Ramp account, connected via OAuth.
Tools: ramp.connect (OAuth authorize URL), ramp.spend_analysis, ramp.agent_card (scoped single-use virtual card), ramp.settle (card + settlement in one call), ramp.compliance_screen (pre-screen before issuing a card — FATF, sanctions, PEP, UBO checks in parallel).
ramp.agent_card requires the cards:read_agentic scope, granted during ramp.connect.
Use case: corporate treasury uses Ramp for expense management, routes cross-border supplier payments through DPX.`,
    keywords: ['ramp', 'corporate card', 'agent card', 'spend', 'expense', 'virtual card', 'fiat', 'ramp.settle', 'ramp.connect', 'corporate spend', 'compliance screen'],
    url: 'https://docs.untitledfinancial.com/integrations/ramp',
  },
  {
    title:   'Smart contracts — addresses and ABIs',
    section: 'Protocol',
    content: `All DPX contracts deployed on Base mainnet (chainId 8453), verified on Sourcify.
See WALLETS.md / the contracts section of the DPX README for current addresses — do not hardcode addresses from documentation snapshots, verify against the live contract registry first.
Supported settlement assets: USDC, EURC, USDT, plus the DPX-issued stablecoin.
DPXSettlementRouter.settle() is caller-funded — DPX returns execution params, the caller pays their own gas and funds their own wallet.`,
    keywords: ['contract', 'contracts', 'address', 'addresses', 'base', 'mainnet', 'router', 'settlement router', 'abi', 'deployed', 'sourcify', 'usdc', 'eurc'],
    url: 'https://docs.untitledfinancial.com/protocol/contracts',
  },
  {
    title:   'Regulatory — MiCA, GENIUS Act, SFDR, FATF',
    section: 'Compliance',
    content: `DPX regulatory positioning:
EU MiCA: DPX is protocol infrastructure, not an e-money institution or CASP. ESG data meets SFDR/CSRD PAI disclosure requirements.
US GENIUS Act: DPX settlement flows use compliant payment stablecoins.
FATF R16 Travel Rule: originator/beneficiary data embedded in every transaction. KYA (agent.kya_register/verify) provides the originator attestation for agent-initiated payments.
compliance.regulatory_calendar returns the current structured calendar of in-effect and upcoming obligations across these frameworks, mapped to the specific DPX tools/endpoints that satisfy each one.
UK FCA: DPX does not hold client money and operates an infrastructure-only model.`,
    keywords: ['mica', 'genius act', 'sfdr', 'csrd', 'fatf', 'travel rule', 'basel', 'fca', 'regulatory', 'compliance', 'regulation', 'stablecoin regulation', 'legal', 'regulatory calendar'],
    url: 'https://docs.untitledfinancial.com/protocol/regulatory',
  },
  {
    title:   'Commodity & climate forecast — 11 symbols',
    section: 'Intelligence',
    content: `DPX climate-driven commodity forecasting covers 11 symbols: WHEAT, CORN, SOYB, COFFEE, COCOA, COTTON, SUGAR, WTI, NG, COPPER, LUMBER.
Tools: forecast.commodity_outlook (single-symbol 30/60/90d signal), forecast.portfolio_stress (up to 20 weighted positions), forecast.scenario (named or custom climate scenarios — la_nina, el_nino, hurricane, drought, etc.), forecast.production_regions (~40 global regions ranked by climate risk), forecast.calendar (12 seasonal event windows).
Signals reflect supply-constraint risk from climate — not a financial recommendation.
Cache: 1h–24h depending on tool.`,
    keywords: ['commodity', 'forecast', 'oil', 'wheat', 'corn', 'copper', 'natural gas', 'wti', 'climate', 'scenario', 'production regions', 'portfolio stress'],
    url: 'https://docs.untitledfinancial.com/api/commodity-forecast',
  },
  {
    title:   'FX intelligence — corridors, rates, cost certainty',
    section: 'Intelligence',
    content: `DPX FX Intelligence covers major currency corridors with real-time rate data and settlement cost analysis.
Tools: fx.rate (live mid-market rate), fx.cost_certainty (all-in settlement cost incl. fees + FX spread + variance), fx.corridors (60+ corridors ranked by stability tier), market.fx (per-pair execution risk with SETTLE_NOW/HEDGE/DELAY/AVOID advice and DXY regime), stability.corridor (corridor-specific settlement stability score), stability.settlement_window (18 × 4h ranked execution windows over 72h), stability.stablecoin_route (recommended stablecoin per corridor — USDC/EURC/USDT/others).
DPX recommends EURC (not USDC→EUR conversion) for EUR destinations — eliminates the FX fee entirely.`,
    keywords: ['fx', 'foreign exchange', 'corridor', 'rate', 'currency', 'cost certainty', 'exchange rate', 'fx corridor', 'settlement window', 'stablecoin route'],
    url: 'https://docs.untitledfinancial.com/api/intelligence',
  },
  {
    title:   'Sandbox — testing without live settlement',
    section: 'Getting Started',
    content: `DPX sandbox is available immediately — no sign-up, no API key.
To use sandbox: include "sandbox": true (the default on this npx package) in any settlement/payment tool call. Compliance checks and oracle signals are live. On-chain settlement and Ramp payments are simulated — no real funds move.
Sandbox settlement agent: agent.untitledfinancial.com (same endpoint, sandbox flag differentiates).
Going live: pass sandbox:false explicitly. Ensure the caller's own wallet/account is funded — DPX never holds or moves client funds itself.`,
    keywords: ['sandbox', 'test', 'testing', 'demo', 'simulate', 'simulated', 'no real money', 'try', 'development', 'dev', 'staging'],
    url: 'https://docs.untitledfinancial.com/sandbox',
  },
];

export function searchDocs(query, limit = 5) {
  const terms = String(query ?? '').toLowerCase().split(/\s+/).filter((t) => t.length > 2);
  if (terms.length === 0) return DOCS.slice(0, limit);

  const scored = DOCS.map((doc) => {
    let score = 0;
    for (const term of terms) {
      if (doc.keywords.some((k) => k.includes(term))) score += 3;
      if (doc.title.toLowerCase().includes(term)) score += 2;
      if (doc.section.toLowerCase().includes(term)) score += 1;
      if (doc.content.toLowerCase().includes(term)) score += 1;
    }
    return { doc, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.doc);
}
