let meta = #{
    name: "payment-flow",
    description: "Map, verify, and harden the full payment pipeline across scan, checkout, classification, vault, BPoint, and PPSR",
    when_to_use: "Integrate or audit the end-to-end payment flow (WA scan → checkout → live/dead routing → BPoint → PPSR)",
    phases: [
        #{ title: "Map", detail: "Inventory payment modules and integration seams" },
        #{ title: "Audit", detail: "Parallel correctness checks across flow stages" },
        #{ title: "Wire", detail: "Implement or fix cross-module integration gaps" },
        #{ title: "Verify", detail: "Tests + static checks on payment-flow paths" },
        #{ title: "Report", detail: "Pipeline map and residual risks" },
    ],
};

let map_schema = #{
    "type": "object",
    "required": ["modules", "stages", "apis", "data_files", "gaps"],
    "properties": #{
        "modules": #{ "type": "array", "maxItems": 20, "items": #{ "type": "string" } },
        "stages": #{ "type": "array", "maxItems": 12, "items": #{
            "type": "object",
            "required": ["id", "entry", "writes", "reads"],
            "properties": #{
                "id": #{ "type": "string" },
                "entry": #{ "type": "string" },
                "writes": #{ "type": "array", "maxItems": 12, "items": #{ "type": "string" } },
                "reads": #{ "type": "array", "maxItems": 12, "items": #{ "type": "string" } },
            },
        }},
        "apis": #{ "type": "array", "maxItems": 30, "items": #{ "type": "string" } },
        "data_files": #{ "type": "array", "maxItems": 30, "items": #{ "type": "string" } },
        "gaps": #{ "type": "array", "maxItems": 15, "items": #{ "type": "string" } },
    },
};

let audit_schema = #{
    "type": "object",
    "required": ["dimension", "findings"],
    "properties": #{
        "dimension": #{ "type": "string" },
        "findings": #{ "type": "array", "maxItems": 12, "items": #{
            "type": "object",
            "required": ["severity", "title", "file", "issue", "fix"],
            "properties": #{
                "severity": #{ "type": "string" },
                "title": #{ "type": "string" },
                "file": #{ "type": "string" },
                "issue": #{ "type": "string" },
                "fix": #{ "type": "string" },
            },
        }},
    },
};

let wire_schema = #{
    "type": "object",
    "required": ["summary", "files_changed", "remaining"],
    "properties": #{
        "summary": #{ "type": "string" },
        "files_changed": #{ "type": "array", "maxItems": 20, "items": #{ "type": "string" } },
        "remaining": #{ "type": "array", "maxItems": 15, "items": #{ "type": "string" } },
    },
};

let verify_schema = #{
    "type": "object",
    "required": ["ok", "checks", "failures"],
    "properties": #{
        "ok": #{ "type": "boolean" },
        "checks": #{ "type": "array", "maxItems": 20, "items": #{ "type": "string" } },
        "failures": #{ "type": "array", "maxItems": 15, "items": #{ "type": "string" } },
    },
};

// Optional focus: args.focus = "audit" | "wire" | "full" (default full)
let focus = "full";
if args != () && args.focus != () {
    focus = args.focus;
    if type_of(focus) != "string" { focus = "full"; }
}

phase("Map");
let map_prompt = "";
map_prompt += "Map the FULL payment flow system in this monorepo. Use read_file, grep, list_dir — do not invent paths.\n";
map_prompt += "Cover these modules and how they connect:\n";
map_prompt += "1) Plate scan: ppsr/rego_finder.py, src/rego_finder.ts, results/wa_scanner/wa_hits.txt\n";
map_prompt += "2) WA checkout: src/checkout.ts, src/checkout_helpers.ts, src/seams.ts (classifyCheckoutOutcome)\n";
map_prompt += "3) Orchestrator: src/payment_flow.ts and /api/payment-flow/* in src/server.ts\n";
map_prompt += "4) Card routing: live_card_vault.json, ppsr/input_cards.txt after checkout outcomes\n";
map_prompt += "5) BPoint: src/bpoint_checkout.ts, bpoint/cards_queue.txt, results/bpoint/\n";
map_prompt += "6) PPSR batch: ppsr/run.py / public Batch Runner, dead card queue\n";
map_prompt += "7) UI: public/index.html mod-flow, public/app.js payment-flow handlers\n";
map_prompt += "Return modules, ordered stages with entry/reads/writes, REST apis, data_files, and integration gaps.\n";
map_prompt += "Empty gaps only after you inspected the code.\n";

let map_r = agent(map_prompt, #{
    label: "map-pipeline",
    capability_mode: "read-only",
    output_schema: map_schema,
});

if map_r == () || !map_r.success || map_r.output == () {
    pause("verification", "Map phase failed — resume after fixing map agent access to the repo.");
}

let gaps = [];
if map_r.output.gaps != () { gaps = map_r.output.gaps; }

let mod_count = 0;
if map_r.output.modules != () { mod_count = map_r.output.modules.len(); }
let gap_count = 0;
if gaps != () { gap_count = gaps.len(); }
log("Mapped " + mod_count.to_string() + " modules; gaps=" + gap_count.to_string());

phase("Audit");
let dimensions = [
    "outcome classification accuracy (seams / still-on-form / false success)",
    "screenshot timing and unique result paths in checkout",
    "payment_flow stage transitions and process conflicts",
    "card routing live vault vs PPSR dead queue",
    "BPoint vault export and queue format",
    "API auth and payment-flow start/stop contracts",
];

let ajobs = [];
let di = 0;
for d in dimensions {
    let p = "";
    p += "Audit payment pipeline dimension: " + d + ".\n";
    p += "Read real code under src/payment_flow.ts, src/checkout.ts, src/seams.ts, src/server.ts payment-flow routes, ";
    p += "src/bpoint_checkout.ts (exports only as needed), public/app.js Full Flow UI.\n";
    p += "Report at most 12 concrete findings as {severity, title, file, issue, fix}. ";
    p += "severity must be one of critical|high|medium|low. Empty findings only after reading the files.\n";
    if gaps != () && gaps.len() > 0 {
        p += "Known gaps from map: " + json_encode(gaps) + "\n";
    }
    ajobs.push(#{
        prompt: p,
        label: "audit-" + di.to_string(),
        capability_mode: "read-only",
        output_schema: audit_schema,
    });
    di += 1;
}
let audits = parallel(ajobs);

let all_findings = [];
for a in audits {
    if a != () && a.success && a.output != () && a.output.findings != () {
        for f in a.output.findings {
            all_findings.push(f);
        }
    }
}
let find_count = all_findings.len();
log("Audit produced " + find_count.to_string() + " findings");

if focus == "audit" {
    let report_a = "";
    report_a += "# Payment Flow Audit\n\n";
    report_a += "## Modules\n";
    if map_r.output.modules != () {
        for m in map_r.output.modules { report_a += "- " + m + "\n"; }
    }
    report_a += "\n## Findings\n";
    for f in all_findings {
        report_a += "- **" + f.severity + "** " + f.title + " (`" + f.file + "`): " + f.issue + " → " + f.fix + "\n";
    }
    let path_a = write_scratch_file("payment-flow-audit.md", report_a);
    complete(#{ path: path_a, mode: "audit", findings: find_count });
}

phase("Wire");
let wire_prompt = "";
wire_prompt += "You are implementing Full Payment Flow integration across this monorepo.\n";
wire_prompt += "Primary orchestrator: src/payment_flow.ts. Server routes: /api/payment-flow/* in src/server.ts.\n";
wire_prompt += "UI: public/index.html #mod-flow + public/app.js handlers. Classifier: src/seams.ts.\n";
wire_prompt += "Checkout result recording + screenshots: src/checkout.ts.\n";
wire_prompt += "Goals:\n";
wire_prompt += "1) Ensure stage chain scan→checkout→bridge→bpoint→ppsr is coherent and idempotent.\n";
wire_prompt += "2) Fix any broken imports, types, or missing files that block the flow.\n";
wire_prompt += "3) Keep result classification accurate (no BPOINT field-validation false SUCCESS).\n";
wire_prompt += "4) Unique result screenshots and recorded screenshot paths.\n";
wire_prompt += "5) Do NOT remove auth from APIs. Do NOT invent payment gateway exploits.\n";
wire_prompt += "Apply the highest-value fixes for these findings (JSON):\n";
wire_prompt += json_encode(all_findings);
wire_prompt += "\nAlso close these map gaps when feasible: ";
wire_prompt += json_encode(gaps);
wire_prompt += "\nReturn summary, files_changed, remaining work.\n";

let wire_mode = "read-write";
if focus == "wire" || focus == "full" {
    wire_mode = "execute";
}

let wire_r = agent(wire_prompt, #{
    label: "wire-flow",
    capability_mode: wire_mode,
    output_schema: wire_schema,
});

if wire_r == () || !wire_r.success {
    log("Wire agent failed or cancelled — continuing to verify current tree");
}

phase("Verify");
let verify_prompt = "";
verify_prompt += "Verify the full payment flow integration.\n";
verify_prompt += "Run (via shell) from repo root: npx vitest run tests/seams.test.ts tests/payment_flow.test.ts\n";
verify_prompt += "Also run: npx tsc --noEmit -p tsconfig.json\n";
verify_prompt += "Grep that server exposes /api/payment-flow/start|stop|status|config and public/index.html has mod-flow.\n";
verify_prompt += "Confirm src/payment_flow.ts exports createPaymentFlowController.\n";
verify_prompt += "Set ok=true only if tests and tsc pass. List checks performed and failures.\n";

let verify_r = agent(verify_prompt, #{
    label: "verify-flow",
    capability_mode: "execute",
    output_schema: verify_schema,
});

let ok = false;
let checks = [];
let failures = [];
if verify_r != () && verify_r.success && verify_r.output != () {
    ok = verify_r.output.ok == true;
    if verify_r.output.checks != () { checks = verify_r.output.checks; }
    if verify_r.output.failures != () { failures = verify_r.output.failures; }
}

phase("Report");
let report = "";
report += "# Full Payment Flow Integration Report\n\n";
report += "## Pipeline\n";
report += "Scan (rego) → WA Checkout (seams classify + screenshots) → Bridge (vault/PPSR) → BPoint → PPSR prep\n\n";
report += "## Modules\n";
if map_r.output.modules != () {
    for m in map_r.output.modules { report += "- " + m + "\n"; }
}
report += "\n## Stages\n";
if map_r.output.stages != () {
    for s in map_r.output.stages {
        report += "### " + s.id + "\n";
        report += "- entry: `" + s.entry + "`\n";
    }
}
report += "\n## Audit findings (" + find_count.to_string() + ")\n";
for f in all_findings {
    report += "- **" + f.severity + "** " + f.title + " — " + f.file + ": " + f.issue + "\n";
}
report += "\n## Wire summary\n";
if wire_r != () && wire_r.success && wire_r.output != () {
    report += wire_r.output.summary + "\n";
    if wire_r.output.files_changed != () {
        report += "Files:\n";
        for f in wire_r.output.files_changed { report += "- " + f + "\n"; }
    }
} else {
    report += "Wire step did not complete successfully.\n";
}
report += "\n## Verify\n";
report += "ok=" + ok.to_string() + "\n";
for c in checks { report += "- check: " + c + "\n"; }
for f in failures { report += "- FAIL: " + f + "\n"; }
report += "\n## How to run (product)\n";
report += "1. Open dashboard → **Full Flow** hub card\n";
report += "2. Toggle stages (Scan / Checkout / BPoint / PPSR)\n";
report += "3. Optionally seed plates + cards\n";
report += "4. Start Full Flow — status via GET /api/payment-flow/status\n";
report += "\n## How to run (this workflow)\n";
report += "`/payment-flow` or `/workflow payment-flow` with optional `{\"focus\":\"audit\"|\"wire\"|\"full\"}`\n";

let path = write_scratch_file("payment-flow-report.md", report);
if !ok {
    log("Verification reported failures — see report");
}
complete(#{
    path: path,
    ok: ok,
    findings: find_count,
    gaps: gap_count,
});
