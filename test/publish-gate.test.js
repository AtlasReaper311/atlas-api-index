import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The production job is allowed to start only for the explicit publish step.
// That step waits for required CI. A push to main does not publish.
// Expectations below are the current workflow, not a second copy of its if.

const DEV_PUSH_IS_ALLOWED = true;
const DISPATCH_OFF_MAIN_IS_ALLOWED = true;
const PUBLISH_PIN = "d1b1b308301c1413788a201bbcc128e117495f8d";
const OLD_PUBLISH_PIN = "c129326d68fcec0481eb475c4b101d6a3ffe7eb7";

const source = readFileSync(
  new URL("../.github/workflows/deploy.yml", import.meta.url),
  "utf8",
);

const CONDITIONS = {
  "github.event_name == 'workflow_dispatch' || github.ref_name != 'main'": (event, ref) =>
    event === "workflow_dispatch" || ref !== "main",
  "always() && (github.event_name == 'workflow_dispatch' || github.ref_name != 'main') && (needs.checks-passed.result == 'success' || needs.checks-passed.result == 'skipped')":
    (event, ref) => event === "workflow_dispatch" || ref !== "main",
  "always() && (github.event_name == 'workflow_dispatch' || github.ref_name != 'main')": (event, ref) =>
    event === "workflow_dispatch" || ref !== "main",
  "github.event_name == 'workflow_dispatch'": (event) => event === "workflow_dispatch",
  "github.event_name == 'workflow_dispatch' && github.ref_name == 'main'": (event, ref) =>
    event === "workflow_dispatch" && ref === "main",
};

function jobs(text) {
  const jobsAt = text.indexOf("\njobs:\n");
  if (jobsAt < 0) {
    throw new Error("deploy workflow has no jobs block");
  }
  return text.slice(jobsAt);
}

function jobNamed(text, name) {
  const body = jobs(text);
  const start = body.search(new RegExp(`\\n {2}${name}:\\n`));
  if (start < 0) {
    return "";
  }
  const rest = body.slice(start);
  const next = rest.slice(1).search(/\n {2}[a-z0-9-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function conditionOf(job) {
  const conditionMatch = job.match(/\n {4}if: \$\{\{([^}]+)\}\}/);
  if (!conditionMatch) {
    return "";
  }
  return conditionMatch[1].replace(/\s+/g, " ").trim().replaceAll('"', "'");
}

function starts(text, event, ref) {
  const trigger = text.slice(0, text.indexOf("\njobs:\n"));
  if (!new RegExp("^ {2}" + event + ":", "m").test(trigger)) {
    return false;
  }
  if (event === "push") {
    const start = trigger.search(/^ {2}push:/m);
    const rest = trigger.slice(start);
    const boundary = rest.slice(1).search(/\n {2}[a-z]/);
    const block = boundary < 0 ? rest : rest.slice(0, boundary + 1);
    const bracket = block.match(/branches:\s*\[([^\]]+)\]/);
    if (!bracket) {
      throw new Error("push trigger has no branch list");
    }
    const names = bracket[1].split(",").map((name) => name.trim().replace(/['"]/g, ""));
    if (!names.includes(ref)) {
      return false;
    }
  }
  const deploy = jobNamed(text, "deploy");
  if (!deploy) {
    throw new Error("deploy workflow has no deploy job");
  }
  const condition = conditionOf(deploy);
  if (!condition) {
    return true;
  }
  const rule = CONDITIONS[condition];
  if (!rule) {
    throw new Error(`unrecognised publish condition: ${condition}`);
  }
  return rule(event, ref);
}

function usesPublishGate(text) {
  return (
    text.includes("require_publish_checks.py") ||
    text.includes("/.github/workflows/deploy-worker.yml@") ||
    text.includes("/.github/workflows/validate-static.yml@")
  );
}

function explicitPublish(text) {
  if (!starts(text, "workflow_dispatch", "main") || starts(text, "push", "main")) {
    return false;
  }
  const gate = jobNamed(text, "checks-passed");
  const deploy = jobNamed(text, "deploy");
  if (!gate || !deploy) {
    return false;
  }
  if (!gate.includes("require_publish_checks.py")) {
    return false;
  }
  if (!gate.includes(`ref: ${PUBLISH_PIN}`)) {
    return false;
  }
  if (gate.includes(OLD_PUBLISH_PIN) || deploy.includes(OLD_PUBLISH_PIN)) {
    return false;
  }
  if (!/^ {4}timeout-minutes: 35$/m.test(gate)) {
    return false;
  }
  if (!gate.includes('ATLAS_PUBLISH_WAIT_SECONDS: "1800"')) {
    return false;
  }
  if (text.replace(gate, "").includes("ATLAS_PUBLISH_WAIT_SECONDS")) {
    return false;
  }
  const gateCondition = conditionOf(gate);
  if (
    !gateCondition.includes("github.event_name == 'workflow_dispatch'") ||
    !gateCondition.includes("github.ref_name == 'main'") ||
    gateCondition.includes("||")
  ) {
    return false;
  }
  if (!deploy.includes("always()")) {
    return false;
  }
  if (!deploy.includes("needs.checks-passed.result == 'success'")) {
    return false;
  }
  if (!deploy.includes("needs.checks-passed.result == 'skipped'")) {
    return false;
  }
  if (!deploy.includes(`deploy-worker.yml@${PUBLISH_PIN}`)) {
    return false;
  }
  if (!deploy.includes("caller_event: ${{ github.event_name }}")) {
    return false;
  }
  return usesPublishGate(text);
}

test("a valid explicit publish is allowed", () => {
  assert.equal(explicitPublish(source), true);
  assert.equal(starts(source, "workflow_dispatch", "main"), true);
  assert.equal(usesPublishGate(source), true);
  assert.equal(source.includes(OLD_PUBLISH_PIN), false);
});

test("an invalid explicit publish is refused", () => {
  const oldPin = source.replaceAll(PUBLISH_PIN, OLD_PUBLISH_PIN);
  const shortTimeout = source.replace("timeout-minutes: 35", "timeout-minutes: 10");
  const noWait = source.replace('          ATLAS_PUBLISH_WAIT_SECONDS: "1800"\n', "");
  const waitOnPush = source.replace(
    "github.event_name == 'workflow_dispatch' && github.ref_name == 'main'",
    "github.event_name == 'workflow_dispatch' || github.ref_name != 'main'",
  );
  const failedGateStillDeploys = source.replace(
    " && (needs.checks-passed.result == 'success' || needs.checks-passed.result == 'skipped')",
    "",
  );
  const missingCallerEvent = source.replace("\n      caller_event: ${{ github.event_name }}", "");
  const pushToMain = [
    "on:",
    "  push:",
    "    branches: [main]",
    "jobs:",
    "  deploy:",
    "    uses: AtlasReaper311/atlas-infra/.github/workflows/deploy-worker.yml@example",
    "",
  ].join("\n");

  assert.equal(explicitPublish(oldPin), false);
  assert.equal(explicitPublish(shortTimeout), false);
  assert.equal(explicitPublish(noWait), false);
  assert.equal(explicitPublish(waitOnPush), false);
  assert.equal(explicitPublish(failedGateStillDeploys), false);
  assert.equal(explicitPublish(missingCallerEvent), false);
  assert.equal(explicitPublish(pushToMain), false);
  assert.equal(starts(pushToMain, "push", "main"), true);
  assert.equal(explicitPublish(source), true);
});

test("a push to main is refused", () => {
  assert.equal(starts(source, "push", "main"), false);
});

test("any other main event is refused", () => {
  for (const event of ["pull_request", "workflow_run", "schedule"]) {
    assert.equal(starts(source, event, "main"), false, event);
  }
});

test("a dev push still publishes dev", () => {
  assert.equal(starts(source, "push", "dev"), DEV_PUSH_IS_ALLOWED);
});

test("a dispatch off main still starts the deploy job", () => {
  assert.equal(starts(source, "workflow_dispatch", "dev"), DISPATCH_OFF_MAIN_IS_ALLOWED);
});

test("a push-to-main workflow is detected", () => {
  const invalid = [
    "on:",
    "  push:",
    "    branches: [main]",
    "jobs:",
    "  deploy:",
    "    uses: AtlasReaper311/atlas-infra/.github/workflows/deploy-worker.yml@example",
    "",
  ].join("\n");
  assert.equal(starts(invalid, "push", "main"), true);
  assert.equal(starts(source, "push", "main"), false);
});
