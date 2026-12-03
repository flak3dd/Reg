---
name: multi-agent-review
description: >-
  Multi-agent review protocol spanning two distinct agents across separate chats or turns.
  Agent 1 analyzes workspace cartography, opens intersection threads with evidence and critic proposals, and produces a handoff file.
  Agent 2 spot-checks evidence, replies to threads (agree/refine/counter/expand), synthesizes cross-cutting themes, and closes the review.
---

# Multi-agent review

**Completion rule:** this skill is **incomplete** until **two different agents** each finish their part.

| Part | Who | Done when |
|------|-----|-----------|
| **Part 1 — Initial review** | Agent 1 only | A self-contained `.md` is saved with cartography + open intersection threads; Responder blocks still pending |
| **Part 2 — Reply + close** | Agent 2 only (must be a **different** agent/chat) | Every thread has a Responder reply; Synthesis + completion stamp filled |

**Forbidden:** one agent running Part 1 then Part 2 in the same turn or same chat. After Part 1, **stop**. The operator (or orchestrator) **copy-pastes the Part 1 markdown** into a second agent and tells it to run **Part 2 only**.

## Use when / Don't use when

**Use when**
- User wants multi-agent review with a handoff file between agents
- They explicitly want a second agent to reply to the first’s findings
- Scope is a workspace, repo, or named subsystem

**Don't use when**
- One agent is expected to finish the whole review alone
- They only want a short summary with no reply threads
- Ask is pure idea conceptualisation with no codebase (prefer idea-conceptualisation)

## Part 1 — Agent 1 (initial review)

### Your job
Thoroughly analyse the workspace and produce **one complete Part 1 markdown**. Do **not** write Responder replies, Synthesis decisions, or pretend to be Agent 2.

### Steps
1. Confirm root path and optional lens (security, reliability, UX, perf).
2. Map entry points, modules, data flows, trust boundaries, tests, failure modes.
3. Write the artifact (path: user-named, or `workspace-review-part1-<YYYY-MM-DD>.md` under the review root).
4. Open **≥5** intersection threads (more if the tree is large) with Evidence (file/symbol). Prefer findings that invite disagreement or refinement.
5. Leave every `**Responder — reply**` as `*(pending — Agent 2)*`.
6. End the file with a **Handoff block** (required):

```markdown
## Handoff to Agent 2
- **Part 1 status:** complete
- **Artifact path:** <path>
- **Instruction for operator:** Copy this entire markdown into a *different* agent and say: run Multi-agent review **Part 2 only** on the pasted document; do not redo Part 1.
- **Open thread IDs:** T-01, T-02, …
```

7. Tell the user Part 1 is done, give the path, and **stop**. Do not start Part 2.

### Part 1 required sections
1. Scope  
2. Cartography  
3. Intersection threads (Critic proposals only; replies pending)  
4. Handoff to Agent 2  

Do **not** include Cross-cutting themes or Synthesis in Part 1 (those are Part 2).

### Thread schema (Part 1 opens these)

```markdown
### Thread T-<nn>: <short title>

| | |
|--|--|
| **Area** | path or subsystem |
| **Severity** | blocker / high / medium / low / nit |
| **Kind** | bug / risk / design / enhance / delete / test / docs |
| **Evidence** | file:line or symbol (required) |
| **Status** | open |

**Critic — proposal**
- Mechanism (what’s wrong or missing).
- Concrete edit or enhancement.
- Falsifier: what would prove this wrong.

**Responder — reply**
*(pending — Agent 2)*

**Intersection note**
*(pending — Agent 2 may link related threads)*
```

## Part 2 — Agent 2 (different agent)

### Your job
You receive the Part 1 markdown **pasted into your chat** (and/or a file path). You are **not** Agent 1. Spot-check Evidence; fill replies; close the review. Do **not** rebuild cartography from scratch or renumber threads unless a thread is invalid (mark deferred and say why).

### Steps
1. Confirm you are running **Part 2 only** and that the paste includes Part 1 Handoff.
2. For each thread: fill `**Responder — reply**` (stance: agree / refine / counter / expand + evidence + hardened action or defer). Set Status to `replied` / `resolved` / `deferred`.
3. Fill Intersection notes (link T-IDs that collide).
4. Add sections:
   - **Cross-cutting themes**
   - **Synthesis** (agreed changes, contested, non-goals, ordered next slices)
   - **Part 2 complete** stamp (agent label if known, date)
5. Save as `workspace-review-complete-<YYYY-MM-DD>.md` (or overwrite with user permission). Keep Part 1 Critic text intact.
6. Tell the user Part 2 is done and the skill run is **complete**.

### Responder reply shape

```markdown
**Responder — reply**
- **Stance:** agree | refine | counter | expand
- **Evidence:** …
- **Hardened action:** … (or defer: trigger = …)
```

## Orchestrator / operator checklist

1. Ask Agent 1: run **Multi-agent review Part 1** on `<root>`.  
2. Wait until Part 1 markdown + Handoff exist.  
3. **Copy-paste** that markdown into Agent 2 (different chat/agent).  
4. Ask Agent 2: run **Multi-agent review Part 2 only** on the pasted doc.  
5. Skill is complete only when Part 2 file exists with no `*(pending — Agent 2)*` left.

## Quality bar

- Two agents, two parts — non-negotiable for “complete”.
- Part 1 alone is a valid deliverable but **skill incomplete**.
- Evidence required on every Critic proposal.
- Part 2 must not delete Critic text.
- Keep recipe free of assistant-specific wiring unless the user asked to map a stack.

## Narrowing

- **Part 1 only:** stop after Handoff (default when this agent is first).  
- **Part 2 only:** require pasted Part 1; refuse to invent a new Part 1.  
- **Lens** (security / reliability): same split; bias Kind/Severity.
