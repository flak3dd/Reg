let meta = #{
    name: "frontend-harden",
    description: "Map frontend + all endpoints, plan hardening and performance work, optionally execute, then report enhancements",
    when_to_use: "Run full frontend endpoint audit, hardening, optimization, and enhancement plan",
    phases: [
        #{ title: "Discover", detail: "Map UI surfaces and endpoints" },
        #{ title: "Evaluate", detail: "Parallel security, performance, a11y, architecture review" },
        #{ title: "Plan", detail: "Prioritized hardening and optimization plan" },
        #{ title: "Gate", detail: "User approves execution scope" },
        #{ title: "Execute", detail: "Apply approved hardening and optimization" },
        #{ title: "Verify", detail: "Check changes and list residual risks" },
        #{ title: "Report", detail: "Final report with enhancements" },
    ],
};

// --- schemas ---
let map_schema = #{
    "type": "object",
    "required": ["has_frontend", "frontend_roots", "endpoint_inventory", "stack_notes", "gaps"],
    "properties": #{
        "has_frontend": #{ "type": "boolean" },
        "frontend_roots": #{ "type": "array", "maxItems": 20, "items": #{ "type": "string" } },
        "endpoint_inventory": #{ "type": "array", "maxItems": 40, "items": #{
            "type": "object",
            "required": ["method_or_surface", "path_or_command", "auth", "notes"],
            "properties": #{
                "method_or_surface": #{ "type": "string" },
                "path_or_command": #{ "type": "string" },
                "auth": #{ "type": "string" },
                "notes": #{ "type": "string" },
            },
        }},
        "stack_notes": #{ "type": "string" },
        "gaps": #{ "type": "array", "maxItems": 15, "items": #{ "type": "string" } },
    },
};

let findings_schema = #{
    "type": "object",
    "required": ["dimension", "findings"],
    "properties": #{
        "dimension": #{ "type": "string" },
        "findings": #{ "type": "array", "maxItems": 10, "items": #{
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

let plan_schema = #{
    "type": "object",
    "required": ["summary", "work_items", "out_of_scope", "risks"],
    "properties": #{
        "summary": #{ "type": "string" },
        "work_items": #{ "type": "array", "maxItems": 12, "items": #{
            "type": "object",
            "required": ["id", "priority", "category", "title", "files", "acceptance"],
            "properties": #{
                "id": #{ "type": "string" },
                "priority": #{ "type": "string" },
                "category": #{ "type": "string" },
                "title": #{ "type": "string" },
                "files": #{ "type": "array", "maxItems": 8, "items": #{ "type": "string" } },
                "acceptance": #{ "type": "string" },
            },
        }},
        "out_of_scope": #{ "type": "array", "maxItems": 10, "items": #{ "type": "string" } },
        "risks": #{ "type": "array", "maxItems": 10, "items": #{ "type": "string" } },
    },
};

let exec_schema = #{
    "type": "object",
    "required": ["changed_files", "summary", "skipped"],
    "properties": #{
        "changed_files": #{ "type": "array", "maxItems": 30, "items": #{ "type": "string" } },
        "summary": #{ "type": "string" },
        "skipped": #{ "type": "array", "maxItems": 15, "items": #{ "type": "string" } },
    },
};

let verify_schema = #{
    "type": "object",
    "required": ["ok", "checks", "residual_risks"],
    "properties": #{
        "ok": #{ "type": "boolean" },
        "checks": #{ "type": "array", "maxItems": 15, "items": #{ "type": "string" } },
        "residual_risks": #{ "type": "array", "maxItems": 15, "items": #{ "type": "string" } },
    },
};

let enhance_schema = #{
    "type": "object",
    "required": ["enhancements"],
    "properties": #{
        "enhancements": #{ "type": "array", "maxItems": 12, "items": #{
            "type": "object",
            "required": ["title", "why", "effort"],
            "properties": #{
                "title": #{ "type": "string" },
                "why": #{ "type": "string" },
                "effort": #{ "type": "string" },
            },
        }},
    },
};

// --- args ---
let root = if args == () { () } else { args.root };
if root == () { pause("verification", "Pass args.root — absolute or repo-relative path to the project (e.g. . or /path/to/app)."); }

let base_url = if args == () { () } else { args.base_url };
let execute_pref = if args == () { () } else { args.execute };
// execute: true | false | "ask" (default ask)
let execute_mode = "ask";
if execute_pref == true { execute_mode = "yes"; }
if execute_pref == false { execute_mode = "no"; }
if type_of(execute_pref) == "string" {
    if execute_pref == "yes" || execute_pref == "true" { execute_mode = "yes"; }
    if execute_pref == "no" || execute_pref == "false" { execute_mode = "no"; }
}

let root_json = json_encode(root);
let base_url_json = if base_url == () { "null" } else { json_encode(base_url) };

// ========== Discover ==========
phase("Discover");
log("Mapping frontend surfaces and endpoints under " + root);

let discover_prompt = "";
discover_prompt += "You are auditing a software project for its frontend UI and all HTTP/API/CLI operator endpoints.\n";
discover_prompt += "Project root: " + root_json + "\n";
discover_prompt += "Optional live base_url for reference only (do not attack external systems): " + base_url_json + "\n";
discover_prompt += "REQUIRED: use list_dir, grep, and read_file extensively. Do not invent files.\n";
discover_prompt += "Search for: package.json, vite/next/remix configs, src/app, pages, components, *.tsx/*.jsx/*.vue/*.svelte,\n";
discover_prompt += "FastAPI/Flask/Express/Nest routers, OpenAPI, CLI subcommands (argparse/click), deploy ingress.\n";
discover_prompt += "If there is NO browser SPA, set has_frontend=false and inventory CLI/API as operator endpoints.\n";
discover_prompt += "List up to 40 endpoints/surfaces with method_or_surface (GET/POST/CLI/etc), path_or_command, auth, notes.\n";
discover_prompt += "stack_notes: frameworks and versions found. gaps: missing tests, docs, health routes, etc.\n";

let disc = agent(discover_prompt, #{
    label: "discover-map",
    capability_mode: "read-only",
    output_schema: map_schema,
});

if disc == () || !disc.success || disc.output == () {
    complete(#{
        summary: "Discovery failed — cannot continue without a surface map.",
        ok: false,
    });
}

let has_fe = disc.output.has_frontend;
let endpoints = disc.output.endpoint_inventory;
let fe_roots = disc.output.frontend_roots;
let stack = disc.output.stack_notes;
let gaps = disc.output.gaps;
if endpoints == () { endpoints = []; }
if fe_roots == () { fe_roots = []; }
if gaps == () { gaps = []; }
if stack == () { stack = ""; }

log("Discovery: has_frontend=" + has_fe.to_string() + " endpoints=" + endpoints.len().to_string());

// ========== Evaluate (parallel) ==========
phase("Evaluate");

let dimensions = [
    "security and trust boundaries (XSS, CSRF, authz, secrets, SSRF, unsafe HTML, CORS, CLI injection)",
    "performance and Core Web Vitals or CLI hot paths (bundle size, N+1, blocking work, caching)",
    "accessibility and UX robustness (a11y, error states, loading, empty states, keyboard)",
    "architecture and maintainability (layering, endpoint consistency, dead code, API contracts)",
];
let dim_labels = ["security", "performance", "accessibility", "architecture"];

let eval_jobs = [];
let di = 0;
for d in dimensions {
    let p = "";
    p += "Review project root " + root_json + " for: " + d + ".\n";
    p += "has_frontend=" + has_fe.to_string() + ". frontend_roots (JSON): " + json_encode(fe_roots) + "\n";
    p += "endpoint_inventory (JSON): " + json_encode(endpoints) + "\n";
    p += "stack_notes: " + json_encode(stack) + "\n";
    p += "REQUIRED: use grep/read_file on real paths under the root. Cite file paths that exist.\n";
    p += "Return dimension='" + dim_labels[di] + "' and at most 10 findings with severity (critical|high|medium|low),\n";
    p += "title, file, issue, fix. Empty findings only after actually searching the code.\n";
    p += "If no SPA exists, evaluate the CLI/API operator surface as the frontend.\n";
    eval_jobs.push(#{
        prompt: p,
        label: "eval:" + dim_labels[di],
        capability_mode: "read-only",
        output_schema: findings_schema,
    });
    di += 1;
}
let eval_results = parallel(eval_jobs);

let all_findings = [];
let ei = 0;
for r in eval_results {
    // Prefer schema dimension from the agent; fall back to job index only if missing.
    // parallel() returns results in input order, but dimension is still authoritative.
    let dim_name = dim_labels[ei];
    if r != () && r.success && r.output != () && r.output.dimension != () && r.output.dimension != "" {
        dim_name = r.output.dimension;
    }
    if r != () && r.success && r.output != () && r.output.findings != () {
        for f in r.output.findings {
            let item = #{
                severity: f.severity,
                title: f.title,
                file: f.file,
                issue: f.issue,
                fix: f.fix,
                dimension: dim_name,
            };
            all_findings.push(item);
        }
    }
    ei += 1;
}
log("Collected " + all_findings.len().to_string() + " evaluation findings");

// ========== Plan ==========
phase("Plan");
let plan_prompt = "";
plan_prompt += "Synthesize a prioritized hardening + optimization plan for project " + root_json + ".\n";
plan_prompt += "has_frontend=" + has_fe.to_string() + "\n";
plan_prompt += "stack_notes: " + json_encode(stack) + "\n";
plan_prompt += "endpoints (JSON): " + json_encode(endpoints) + "\n";
plan_prompt += "gaps (JSON): " + json_encode(gaps) + "\n";
plan_prompt += "findings (JSON): " + json_encode(all_findings) + "\n";
plan_prompt += "REQUIRED: re-open 2-3 key files with read_file to validate top items before finalizing.\n";
plan_prompt += "Produce work_items (max 12) with id W1.., priority P0/P1/P2, category harden|optimize|enhance,\n";
plan_prompt += "title, files[], acceptance criteria. Prefer high-impact small diffs.\n";
plan_prompt += "out_of_scope: things requiring new product scope. risks: regression risks if we execute.\n";
plan_prompt += "If no browser frontend exists, include items to harden CLI/API and optionally scaffold a minimal safe UI.\n";

let plan_r = agent(plan_prompt, #{
    label: "plan-synthesize",
    capability_mode: "read-only",
    output_schema: plan_schema,
});

if plan_r == () || !plan_r.success || plan_r.output == () {
    complete(#{
        summary: "Plan synthesis failed after discovery/eval.",
        ok: false,
        findings_count: all_findings.len(),
        discovery: disc.output,
    });
}

let plan = plan_r.output;
let work_items = plan.work_items;
if work_items == () { work_items = []; }
log("Plan has " + work_items.len().to_string() + " work items");

// ========== Gate ==========
phase("Gate");
let do_execute = false;
if execute_mode == "yes" {
    do_execute = true;
    log("execute=true from args — proceeding to apply plan");
} else if execute_mode == "no" {
    do_execute = false;
    log("execute=false — plan-only mode");
} else {
    // resumable human gate
    await_user(
        "user",
        "Plan ready with " + work_items.len().to_string()
            + " work items. Resume to EXECUTE hardening/optimization (read-write). "
            + "If you only wanted the plan and enhancements, pass args.execute=false on a new run instead.",
    );
    do_execute = true;
}

let exec_summary = "skipped";
let changed_files = [];
let skipped_items = [];
let verify_ok = true;
let residual = [];
let enhancements = [];
let durable_report_path = "";
let verify_checks = [];

// ========== Execute ==========
// Sequential, main-workspace execute (no isolation_worktree).
// Isolated worktrees never merge back, so verify would inspect the wrong tree.
// Serial order also avoids same-file conflicts across categories.
phase("Execute");
if do_execute {
    let harden_items = [];
    let optimize_items = [];
    let other_items = [];
    for w in work_items {
        if w.category == "harden" {
            if harden_items.len() < 5 { harden_items.push(w); }
        } else if w.category == "optimize" {
            if optimize_items.len() < 4 { optimize_items.push(w); }
        } else {
            if other_items.len() < 3 { other_items.push(w); }
        }
    }

    // Ordered workstreams: harden → optimize → enhance (enhance only if others empty)
    let stream_labels = [];
    let stream_prompts = [];
    if harden_items.len() > 0 {
        let hp = "";
        hp += "Implement HARDENING work items only for project " + root_json + ".\n";
        hp += "Work items JSON: " + json_encode(harden_items) + "\n";
        hp += "Edit the LIVE project workspace (not a throwaway copy).\n";
        hp += "Use read_file before edit; use search_replace/write for minimal safe fixes.\n";
        hp += "Do not invent large new frameworks. Prefer config/headers/validation/small helpers.\n";
        hp += "Run existing tests if present (e.g. python -m unittest or npm test) when feasible.\n";
        hp += "Return changed_files (repo-relative paths), summary, skipped with reasons.\n";
        stream_labels.push("exec:harden");
        stream_prompts.push(hp);
    }
    if optimize_items.len() > 0 {
        let op = "";
        op += "Implement PERFORMANCE/OPTIMIZATION work items only for project " + root_json + ".\n";
        op += "Work items JSON: " + json_encode(optimize_items) + "\n";
        op += "Edit the LIVE project workspace (not a throwaway copy).\n";
        op += "Use read_file before edit. Prefer measurable, low-risk optimizations (lazy load, cache headers,\n";
        op += "avoid N+1, code-split, CLI path batching). Do not break public APIs without noting in skipped.\n";
        op += "Return changed_files (repo-relative paths), summary, skipped.\n";
        stream_labels.push("exec:optimize");
        stream_prompts.push(op);
    }
    if stream_labels.len() == 0 && other_items.len() > 0 {
        let ep = "";
        ep += "Implement the highest-priority safe enhancement items for " + root_json + ".\n";
        ep += "Work items JSON: " + json_encode(other_items) + "\n";
        ep += "Edit the LIVE project workspace. Minimal diffs only.\n";
        ep += "Return changed_files (repo-relative paths), summary, skipped.\n";
        stream_labels.push("exec:enhance");
        stream_prompts.push(ep);
    }

    if stream_labels.len() == 0 {
        exec_summary = "No executable work items after prioritization.";
        log(exec_summary);
    } else {
        log("Launching " + stream_labels.len().to_string() + " sequential main-tree execute agent(s) (no isolation_worktree — verify handoff)");
        let parts = [];
        let si = 0;
        while si < stream_labels.len() {
            log("Execute stream: " + stream_labels[si]);
            let xr = agent(stream_prompts[si], #{
                label: stream_labels[si],
                capability_mode: "execute",
                isolation_worktree: false,
                output_schema: exec_schema,
            });
            if xr != () && xr.success && xr.output != () {
                if xr.output.changed_files != () {
                    for cf in xr.output.changed_files { changed_files.push(cf); }
                }
                if xr.output.skipped != () {
                    for sk in xr.output.skipped { skipped_items.push(sk); }
                }
                if xr.output.summary != () { parts.push(xr.output.summary); }
            } else {
                skipped_items.push(stream_labels[si] + " failed or returned no usable output");
            }
            si += 1;
        }
        exec_summary = parts.len().to_string() + " execute stream(s) completed";
        if parts.len() > 0 {
            exec_summary = parts[0];
            let pi = 1;
            while pi < parts.len() {
                exec_summary += " | " + parts[pi];
                pi += 1;
            }
        }
        log("Execute done; changed_files=" + changed_files.len().to_string() + " (main workspace)");
    }

    // ========== Verify ==========
    // Same workspace as execute — inspect real git status/diff and claimed paths.
    phase("Verify");
    let vp = "";
    vp += "Verify frontend/endpoint hardening/optimization for project root " + root_json + ".\n";
    vp += "Execute agents wrote into THIS workspace (isolation_worktree=false). There is no separate worktree to merge.\n";
    vp += "Plan summary: " + json_encode(plan.summary) + "\n";
    vp += "Claimed changed_files (JSON): " + json_encode(changed_files) + "\n";
    vp += "Skipped claims (JSON): " + json_encode(skipped_items) + "\n";
    vp += "REQUIRED steps:\n";
    vp += "1) Run git status and git diff (or git diff --stat) in the project root.\n";
    vp += "2) read_file each claimed changed_file that exists; note any claimed path missing on disk.\n";
    vp += "3) Run existing tests if present (npm test / python -m unittest / vitest) when feasible; record outcome.\n";
    vp += "4) Set ok=true only if claimed changes exist (or intentional empty) and no critical regressions are evident.\n";
    vp += "List checks performed and residual_risks (include unmerged/orphan claims if any).\n";
    let ver = agent(vp, #{
        label: "verify-changes",
        capability_mode: "execute",
        isolation_worktree: false,
        output_schema: verify_schema,
    });
    if ver != () && ver.success && ver.output != () {
        verify_ok = ver.output.ok;
        if ver.output.residual_risks != () { residual = ver.output.residual_risks; }
        if ver.output.checks != () { verify_checks = ver.output.checks; }
    } else {
        verify_ok = false;
        residual.push("verification agent failed — treat changes as untrusted");
    }
} else {
    phase("Verify");
    log("Skipping execute/verify (plan-only)");
    residual.push("No code changes applied (plan-only run)");
}

// ========== Report ==========
phase("Report");
let ep = "";
ep += "Propose product and engineering enhancements for project " + root_json + ".\n";
ep += "has_frontend=" + has_fe.to_string() + " stack=" + json_encode(stack) + "\n";
ep += "Based on endpoints " + json_encode(endpoints) + " and plan " + json_encode(plan.summary) + ".\n";
ep += "REQUIRED: read README and one architecture/docs file if present. Suggest up to 12 enhancements\n";
ep += "with title, why, effort (S|M|L). Prefer concrete UX/API/observability improvements.\n";
let enh = agent(ep, #{
    label: "suggest-enhancements",
    capability_mode: "read-only",
    output_schema: enhance_schema,
});
if enh != () && enh.success && enh.output != () && enh.output.enhancements != () {
    enhancements = enh.output.enhancements;
}

// Build markdown report
let md = "";
md += "# Frontend / Endpoints Hardening Report\n\n";
md += "## Scope\n\n";
md += "- Root: `" + root + "`\n";
md += "- has_frontend: " + has_fe.to_string() + "\n";
md += "- execute_mode: " + execute_mode + "\n";
md += "- base_url: " + base_url_json + "\n\n";
md += "## Stack\n\n";
md += stack + "\n\n";
md += "## Endpoint / surface inventory\n\n";
for e in endpoints {
    md += "- **" + e.method_or_surface + "** `" + e.path_or_command + "` — auth: " + e.auth + " — " + e.notes + "\n";
}
md += "\n## Gaps\n\n";
for g in gaps { md += "- " + g + "\n"; }
md += "\n## Evaluation findings (" + all_findings.len().to_string() + ")\n\n";
for f in all_findings {
    md += "### [" + f.severity + "] " + f.title + "\n";
    md += "- Dimension: " + f.dimension + "\n";
    md += "- File: `" + f.file + "`\n";
    md += "- Issue: " + f.issue + "\n";
    md += "- Fix: " + f.fix + "\n\n";
}
md += "## Plan\n\n";
md += plan.summary + "\n\n";
for w in work_items {
    md += "### " + w.id + " [" + w.priority + "] (" + w.category + ") " + w.title + "\n";
    md += "- Acceptance: " + w.acceptance + "\n";
    if w.files != () {
        for ff in w.files { md += "- File: `" + ff + "`\n"; }
    }
    md += "\n";
}
if plan.out_of_scope != () {
    md += "## Out of scope\n\n";
    for o in plan.out_of_scope { md += "- " + o + "\n"; }
    md += "\n";
}
if plan.risks != () {
    md += "## Risks\n\n";
    for rsk in plan.risks { md += "- " + rsk + "\n"; }
    md += "\n";
}
md += "## Execution\n\n";
md += "- Applied: " + do_execute.to_string() + "\n";
md += "- Summary: " + exec_summary + "\n";
md += "- Changed files: " + changed_files.len().to_string() + "\n";
for cf in changed_files { md += "  - `" + cf + "`\n"; }
md += "- Skipped:\n";
for sk in skipped_items { md += "  - " + sk + "\n"; }
md += "\n## Verification\n\n";
md += "- ok: " + verify_ok.to_string() + "\n";
md += "- Checks:\n";
for vc in verify_checks { md += "  - " + vc + "\n"; }
md += "- Residual risks:\n";
for rr in residual { md += "  - " + rr + "\n"; }
md += "\n## Suggested enhancements\n\n";
for eh in enhancements {
    md += "### " + eh.title + " (effort " + eh.effort + ")\n";
    md += eh.why + "\n\n";
}
md += "\n---\nGenerated by workflow `frontend-harden`.\n";

// Scratch (run UI) + durable project path under .claude/audits/
let report_path = write_scratch_file("frontend-harden-report.md", md);
let durable_rel = ".claude/audits/frontend-harden-report.md";
let durable_write = "";
durable_write += "Persist the hardening report for project " + root_json + ".\n";
durable_write += "Create directory .claude/audits/ if missing.\n";
durable_write += "Write the FULL markdown body below EXACTLY to path: " + durable_rel + "\n";
durable_write += "Overwrite if the file already exists. Do not summarize or truncate.\n";
durable_write += "After writing, read_file the path and confirm byte length is non-zero.\n";
durable_write += "Return changed_files with exactly that path, summary with absolute or repo-relative path written, skipped empty unless write failed.\n";
durable_write += "\n----- BEGIN REPORT -----\n";
durable_write += md;
durable_write += "\n----- END REPORT -----\n";
let dur = agent(durable_write, #{
    label: "write-durable-report",
    capability_mode: "execute",
    isolation_worktree: false,
    output_schema: exec_schema,
});
if dur != () && dur.success && dur.output != () {
    if dur.output.changed_files != () && dur.output.changed_files.len() > 0 {
        durable_report_path = dur.output.changed_files[0];
    } else if dur.output.summary != () {
        durable_report_path = dur.output.summary;
    } else {
        durable_report_path = durable_rel;
    }
    log("Durable report written: " + durable_report_path);
} else {
    durable_report_path = "";
    residual.push("durable report write failed — scratch-only: " + report_path);
    log("Durable report write failed; scratch path=" + report_path);
}

complete(#{
    summary: "Frontend/endpoints audit complete. findings=" + all_findings.len().to_string()
        + " work_items=" + work_items.len().to_string()
        + " execute=" + do_execute.to_string()
        + " verify_ok=" + verify_ok.to_string()
        + " durable=" + durable_report_path,
    path: report_path,
    durable_path: durable_report_path,
    report: md,
    has_frontend: has_fe,
    endpoint_count: endpoints.len(),
    findings_count: all_findings.len(),
    work_item_count: work_items.len(),
    execute_applied: do_execute,
    verify_ok: verify_ok,
    verify_checks: verify_checks,
    changed_files: changed_files,
    residual_risks: residual,
    enhancements: enhancements,
});
