# next-ticket profile: yl-editor

Repo: `Forne14/yl-editor` (this folder). Read first: `CLAUDE.md`. This file holds only what differs from the shared
`~/.claude/commands/next-ticket.md`. Where the two disagree, this file wins. Where this file and `CLAUDE.md` disagree,
`CLAUDE.md` wins.

`$ARGUMENTS` is an issue number (`#26`), a milestone (`next v2.1.0`), or `next` or nothing.

## Tracker

- **GitHub issues** on `Forne14/yl-editor`: `gh issue view n --comments`. Also read any PR or review the issue cites
  (`gh pr view n --comments`), the `docs/` file for the area and the code it names.
- **A milestone** means the first ready issue in that milestone's order. Each milestone's description ends with
  `Order: #a, #b, …` (`gh api 'repos/Forne14/yl-editor/milestones?state=open' --jq '.[]|"\(.title) :: \(.description)"'`).
- **`next` or nothing:** an open issue with no milestone comes first; give it a milestone, a `class:` label and a place
  in an Order before starting. Otherwise walk the open milestones by version, lowest first, and take the first open
  issue in the Order whose `**Depends on:**` issues are all closed. Skip `adoption` (it runs in the consumer repos) and
  `later` (only when named). Say which ticket you picked and why.
- **`owner` tickets are not skipped.** Do the work up to Yassine's input, then stop and ask.
- Issues are prose, so write 2 to 6 "Done when" lines and state them before implementing. The brief, the self-review
  and the close comment check against them.
- **Rulings** are recorded on the issue.

## What outranks a ticket

The code, the `docs/` files and approved prototypes (`docs/specs/artefacts/`). If the issue contradicts one, stop and
ask Yassine.

## Classes

The `class:` label decides (fix it if it is wrong). There is no spike class. `npm run verify` and the other commands
are explained in `CLAUDE.md`.

| Class | What it is | Gate before the PR |
|---|---|---|
| `code` | store, HTTP, paths, schema, access: no visible change | `npm run verify`, `npm run build`, changelog and docs |
| `chrome` | chrome behaviour with no new visual design | the `code` gate, plus the e2e specs the change touches |
| `design` | anything that changes what the chrome looks like or says on screen, new text included | stop: prototype, Yassine's approval, then `chrome` |
| `decision` | a ruling between options | Yassine's ruling, recorded on the issue; any build is this ticket's next step or a new ticket |
| `docs` | doc edits only | `npm run lint` |
| `release` | version bump, changelog date, tag | `verify`, `build` and CI e2e green on `main`, then ask Yassine before `README.md` → Releasing, and again with the rehearsal's list before the real run. Skip implement and PR |

For `release`, the e2e evidence is the last `main` run that ran e2e, with nothing e2e-relevant merged since. A `design`
ticket whose prototype is already approved is `chrome`. Text, copy and visual choices the ticket doesn't settle are
proposed in the prototype, never picked by you.

## Host contract (`design` and `chrome`)

Before the build, the prototype (or, with no prototype, a comment on the issue) answers each line, with options and a
recommendation where it isn't obvious. Yassine rules on it with the look. A line you can't answer is a question for him.

1. **Source of truth.** What decides which fields, groups and items the chrome dresses (markup, content or layout), and
   when (scan, attach, list swap, refresh)? Layout should never decide it.
2. **What the chrome adds to host markup.** Classes, attributes and child nodes, where they go, and how Done and
   `destroy()` give the markup back exactly.
3. **Host CSS it can't support.** Inline or `contents` wrappers, clipping `overflow`, borders, padding, breakpoints that
   change display, rules keyed on chrome classes. Each is supported, ignored with a `console.warn`, or documented as
   unsupported.
4. **Interactions** with lists and items, other groups, plain fields, nested cases and a field's own element: who wins.
5. **Lifecycle.** Edit, Done, `destroy()`, Discard (including a never-published document), Restore, a catch-up, a list
   swap, a refresh, a save landing after Done, a document the store doesn't return, a locked field.
6. **Warnings.** Which `console.warn` messages, and how often (once per element per mount).
7. **Known limits** accepted as out of scope. Every review gets these as rulings not to re-raise.

The answers become the acceptance lines and the worker's policy. A `chrome` ticket's first brief names the real-browser
checks (`e2e/`) for any geometry it draws.

## Plan review

For a ticket with a host contract, run one review pass on the written policy before the build: a `reviewer`, or the
`code-review` skill on the prototype and policy, attacking it for missing edge cases. Fold what it finds into the host
contract and take new questions to Yassine. Check the plan against the checklist below.

Every plan review asks: **does anything here finish later, or get shared?** Later means an upload, a poll, a scheduled
publish, a save landing after the user's action. Shared means one stream, lock, timer or listener used by two parts. If
yes, do all of this before Yassine approves:

1. **Question the design, not only the cases.** List every mechanism needed to stay correct (a freeze, a hold, a
   re-check, a retry, a re-review) and what simpler design would remove it. If more than two are needed, put the simpler
   designs to Yassine as an artefact (today, the options, a recommendation). On #3 (Media: reshape MediaStore and ship a
   default media widget), a self-saving background upload needed three and cost two review rounds before being replaced.
2. **A full table for what finishes later.** Rows are its states (running, ready, failed, held). Columns are every
   event: Edit, Done, `destroy()`, Discard (including a never-published document), Restore, Publish, a list change, a
   catch-up, a refresh, access lost, and the work finishing while a popover, sheet or another write is open. An empty
   cell is a finding.
3. **An ownership table for what is shared:** who reads it, who may cancel it, who cleans it up, and when ownership
   passes, written as the invariant the code will carry.
4. **Prove browser unknowns now** with a throwaway spec, deleted afterwards.
5. **Three angles in one pass:** lifecycle and races; data the package doesn't control (host markup, stored values,
   store answers, files, clipboards, drags, string overrides); ownership of resources.

**Checklist** of bug classes from past reviews. After each ticket, add the classes its code review found.

- a write that lands later than the user's action;
- two readers of one resource;
- data from the host or the store used without a check;
- a state change on one path that skips a check every other path makes;
- an event that cancels work without telling the editor;
- a test that depends on timing or buffer sizes instead of a held server;
- a new, tighter cap or clamp that content can overflow (an unbreakable word in a narrower box);
- a re-measure that runs on an element the same call just hid (a zero box read as a position);
- an e2e test that loops over every screen in one test and runs near its time limit: one test per screen.

## Branch and setup

- Start clean: on `main`, pulled, `git status` empty, and anything an earlier session left behind cleaned up (see Close).
- `git checkout main && git pull --ff-only && git checkout -b <type>/<slug>` (`fix/publish-at-reason`,
  `feat/postgres-store`, `test/e2e-firefox-axe`).
- Follow `CLAUDE.md` → Testing, Code rules and Public surface. A ticket with a lifecycle table turns it into
  table-driven tests of a pure core.
- **Worker brief**, on top of the shared shape: the `docs/` file and approved prototype by path; the host contract,
  known limits and chrome rules, with invariants written at the top of the main file before the code; which claims are
  e2e-only and which happy-dom checks the shell keeps (never the same rule at two layers); the ticket branch to contain
  (`git merge --ff-only <branch>`); clone `node_modules` from the main checkout; `npm run verify` only, no `test:e2e`,
  `build` or dev server. Name `CHANGELOG.md` and the `docs/` file only if the worker writes them.
- A `chrome` ticket that draws geometry or touches lifecycle (Done, Discard, swaps, saves) runs on `opus` from the first
  brief.
- The lead merges each worker branch into the ticket branch with `--no-ff`. Parallel workers need disjoint files;
  `src/contract.ts` and the stores that must pass it are one piece.

## Gates

- `npm run verify` and `npm run build`, with the summary lines pasted.
- `chrome`: locally only the specs the change touches, `npm run build && npx playwright test e2e/<spec>.spec.ts`, once,
  on the integrated branch, never alongside another test command. Rerun a failure caused by local load (timeouts, lost
  connections, Firefox axe crashes) on its own with `--workers=1`. Say in the PR which specs ran locally.
- CI scope is described in `CLAUDE.md` → Commands. Each push costs minutes: batch fixes into one push per review round,
  and rerun a failed job (`gh run rerun <id> --failed`) instead of pushing to re-trigger. Keep `scripts/ci-scope.ts`
  fail-safe: add a safe pattern only after checking that `e2e/`, `examples/` and `playwright.config.ts` never read the
  file.

## PR, review and merge

- Commit `type(scope): summary (#n)`, ending with the session's Co-Authored-By line.
- **Yassine has authorised the push, the PR and the merge into `main`** by invoking this command, once the gates are
  green. It does not authorise a release, a tag or a version bump.
- `git push -u origin HEAD`, then `gh pr create --base main`. The title is commit-style. The body says what and why,
  then a Tests section that separates what ran in a real browser from what ran only in happy-dom. Put `Closes #n` first
  only when the PR really finishes the issue. End with the Claude Code footer.
- **Code review until clean** (`CLAUDE.md` → Git and release). Give every round the rulings and known limits. Docs-only
  PRs skip it. The PR comment says which minor findings stay and why. Repeated findings of one kind go to Yassine as an
  artefact in `docs/specs/artefacts/` (today, the options, what each looks like for the editor and the site developer,
  a recommendation); meanwhile fix only what is clearly a bug.
- `gh pr checks <N> --watch --interval 20`. Then `gh pr merge <N> --merge --delete-branch` (a merge commit, not a
  squash) and `git checkout main && git pull --ff-only`.

## Close

- **Clean up** after the merge. Remove each of this ticket's worktrees only if `git -C <path> status --porcelain` is
  empty (ignoring `node_modules`) and `git merge-base --is-ancestor <branch> main` passes: then
  `git worktree remove --force <path>` and `git branch -D <branch>`. Then `git worktree prune`, delete merged local
  branches (`git branch --merged main`) and `git fetch --prune`. Never remove uncommitted work or unmerged commits
  (`git cherry main <branch>` prints `+`): report them. Don't delete remote refs by hand.
- Check a `Closes #n` issue closed. If only partly done, comment what landed and what is left.
- **Discovered work** follows the shared fold-in rule. Here a different blast radius means crossing between: the store
  and contract suite (with `migrations/`), the wire and HTTP handlers, access, chrome behaviour, visual design. A visual
  change found in a `code` or `chrome` ticket needs a prototype, so it is its own ticket; so is a new migration or public
  export in a ticket that had none. Note what you folded in on the issue.
- A follow-up past that boundary goes on an open issue that shares its files or concerns (`gh issue edit` and a
  comment). Only if none fits: `gh issue create --title "<area>: <what>" --milestone <m> --label class:<class>` (add
  `owner` if it needs Yassine), body starting with `**Class:**` and `**Depends on:**` lines, then **Done when** lines.
  Add it to the milestone's Order.
- **Update the ticket board** (lead's job, after merge and filing). Its link is not kept in this public repo: ask Yassine
  if you don't have it. Read it with `read_artifact`, then `edit_version` on the version that read returned; never
  republish from a local copy. In the script's arrays:
  - `T`: `[number, title, milestone, status]`, status `done`, `ready`, `ask`, `tri` or `wait`. Set this ticket to
    `done` and add each issue you filed.
  - `SHIP`: add the PR at the top, drop the oldest, keep eight.
  - `LANES` and the current milestone's `ROAD` step.
  - Headline, intro, stats line (pull requests merged, unit tests) and version panels, when the ticket changes them.
  - Consumer cards, when a site's pin changes: read each consumer's `package.json` (`CLAUDE.md` → Public surface).
  - Keep the `claude:search` meta true.
- **Report** in a few lines: what was cleaned or left; the issue, PR, review findings, which CI jobs ran (and whether
  e2e was skipped) and which e2e specs ran locally; the next ready ticket; the board changes; what was folded or filed
  and why; then the discomfort report, including anything only proven in happy-dom.

## Stop rules for this repo

- One ticket per session. Don't start the next one.
- No version bump, tag push or real run of the `release` workflow (`dry_run` off) without Yassine's explicit go-ahead in
  this session, and only on a `class:release` ticket. Never `npm run release` on a laptop.
- Don't change the consumer repos. Read them only as reference.
- Visual and copy decisions come from a rendered prototype Yassine approved, never from your judgement.
- Never edit a shipped migration.
