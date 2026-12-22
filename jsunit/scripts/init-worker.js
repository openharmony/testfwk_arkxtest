#!/usr/bin/env node
/**
 * Hypium Worker Script Generator
 *
 * Usage:
 *   node node_modules/@ohos/hypium/scripts/init-worker.js [--project <path>]
 *
 * Generates __parallelWorker.ets in the ohosTest worker directory
 * and registers it in build-profile.json5.
 *
 * This script is idempotent — running it multiple times is safe.
 */

const fs = require('fs');
const path = require('path');

// --- Configuration ---
const WORKER_TEMPLATE = `import { MessageEvents, ThreadWorkerGlobalScope, worker } from '@kit.ArkTS';
import { Hypium } from '@ohos/hypium';
import testsuite from '../test/List.test';

const workerPort: ThreadWorkerGlobalScope = worker.workerPort;

interface DelegatorArgs {
  parameters: Record<string, string>;
  bundleName?: string;
  testCaseNames?: string;
  testRunnerClassName?: string;
  moduleName?: string;
}

workerPort.onmessage = (e: MessageEvents) => {
  // abilityDelegatorArguments may become null across postMessage (non-serializable fields).
  // OhReport depends on abilityDelegatorArguments !== null, so ensure non-null.
  let rawArgs: DelegatorArgs | null = e.data.abilityDelegatorArguments as DelegatorArgs | null;
  let parameters: Record<string, string> = (e.data.parameters as Record<string, string>) ?? {};
  let abilityDelegatorArguments: DelegatorArgs = rawArgs ?? { parameters: parameters };
  if (abilityDelegatorArguments.parameters === undefined || abilityDelegatorArguments.parameters === null) {
    abilityDelegatorArguments.parameters = parameters;
  }
  // delegator is not passed via postMessage (non-serializable); Worker obtains it internally.
  Hypium.hypiumParallelWorkerTest(
    null,
    abilityDelegatorArguments,
    testsuite,
    workerPort,
    e.data.assignedSuites
  );
};
`;

const WORKER_FILENAME = '__parallelWorker.ets';
const WORKER_DIR_RELATIVE = 'src/ohosTest/ets/worker';
const TEST_LIST_RELATIVE = 'src/ohosTest/ets/test/List.test';

/**
 * Find the project root by searching for build-profile.json5.
 */
function findProjectRoot(startDir) {
  let dir = startDir;
  for (let i = 0; i < 10; i++) {
    const profilePath = path.join(dir, 'build-profile.json5');
    if (fs.existsSync(profilePath)) {
      return dir;
    }
    // Also check entry/build-profile.json5
    const entryProfile = path.join(dir, 'entry', 'build-profile.json5');
    if (fs.existsSync(entryProfile)) {
      return path.join(dir, 'entry');
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Find the ohosTest directory within the project.
 */
function findOhosTestDir(projectRoot) {
  // Common locations
  const candidates = [
    path.join(projectRoot, 'src', 'ohosTest'),
    path.join(projectRoot, 'entry', 'src', 'ohosTest'),
    path.join(projectRoot, 'src', 'main', 'src', 'ohosTest'), // static project layout
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Generate the Worker script file.
 */
function generateWorkerScript(workerDir, testListPath) {
  if (!fs.existsSync(workerDir)) {
    fs.mkdirSync(workerDir, { recursive: true });
    console.log(`Created directory: ${workerDir}`);
  }

  const workerFilePath = path.join(workerDir, WORKER_FILENAME);

  // Adjust the import path for testsuite based on relative location
  const relativeImport = path.relative(workerDir, testListPath).replace(/\\/g, '/');
  let template = WORKER_TEMPLATE.replace(
    "'../test/List.test'",
    `'${relativeImport}'`
  );

  // Check if file already exists
  if (fs.existsSync(workerFilePath)) {
    const existing = fs.readFileSync(workerFilePath, 'utf8');
    if (existing.trim() === template.trim()) {
      console.log(`Worker script already up-to-date: ${workerFilePath}`);
      return workerFilePath;
    }
    console.log(`Updating worker script: ${workerFilePath}`);
  } else {
    console.log(`Generating worker script: ${workerFilePath}`);
  }

  fs.writeFileSync(workerFilePath, template, 'utf8');
  return workerFilePath;
}

/**
 * Register the Worker script in build-profile.json5.
 * Targets entry/build-profile.json5 (the module-level profile where
 * ohosTest target's buildOption.sourceOption.workers should be registered).
 */
function registerInBuildProfile(projectRoot, workerScriptRelativePath) {
  // entry/build-profile.json5 is the correct location for ohosTest worker registration
  const profilePath = path.join(projectRoot, 'entry', 'build-profile.json5');
  if (!fs.existsSync(profilePath)) {
    console.error(`Error: ${profilePath} not found.`);
    process.exit(1);
  }

  let content = fs.readFileSync(profilePath, 'utf8');

  // Check if already registered
  if (content.includes(WORKER_FILENAME)) {
    console.log(`Worker already registered in: ${profilePath}`);
    return;
  }

  // The ohosTest target has a buildOption that may be empty or have other fields.
  // We need to add sourceOption.workers inside the ohosTest target's buildOption.
  // Pattern: "ohosTest", "config": { "buildOption": { ... } }
  
  // The ohosTest target may have: no config, empty config, empty buildOption, or existing buildOption.
  // We need to add sourceOption.workers inside the ohosTest target's buildOption.

  // Case 1: ohosTest target has existing buildOption with content
  const ohosTestPattern = /("name"\s*:\s*"ohosTest"[\s\S]*?"buildOption"\s*:\s*\{)/;
  if (ohosTestPattern.test(content)) {
    content = content.replace(
      ohosTestPattern,
      `$1\n          "sourceOption": {\n            "workers": [\n              "${workerScriptRelativePath}"\n            ]\n          },`
    );
    fs.writeFileSync(profilePath, content, 'utf8');
    console.log(`Registered worker in: ${profilePath}`);
    return;
  }

  // Case 2: ohosTest target has empty buildOption: "buildOption": {}
  const emptyBuildOptionPattern = /("name"\s*:\s*"ohosTest"[\s\S]*?"buildOption"\s*:\s*\{\s*)\}/;
  if (emptyBuildOptionPattern.test(content)) {
    content = content.replace(
      emptyBuildOptionPattern,
      `$1\n          "sourceOption": {\n            "workers": [\n              "${workerScriptRelativePath}"\n            ]\n          }\n        }`
    );
    fs.writeFileSync(profilePath, content, 'utf8');
    console.log(`Registered worker in: ${profilePath}`);
    return;
  }

  // Case 3: ohosTest target has config but no buildOption
  const configNoBuildOption = /("name"\s*:\s*"ohosTest",\s*"config"\s*:\s*\{)/;
  if (configNoBuildOption.test(content)) {
    content = content.replace(
      configNoBuildOption,
      `$1\n        "buildOption": {\n          "sourceOption": {\n            "workers": [\n              "${workerScriptRelativePath}"\n            ]\n          }\n        }`
    );
    fs.writeFileSync(profilePath, content, 'utf8');
    console.log(`Registered worker in: ${profilePath}`);
    return;
  }

  // Case 4: ohosTest target has no config at all — just "name": "ohosTest"
  // Match: { "name": "ohosTest" } or { "name": "ohosTest", }
  const noConfigPattern = /(\{\s*"name"\s*:\s*"ohosTest"\s*,?\s*)\}/;
  if (noConfigPattern.test(content)) {
    content = content.replace(
      noConfigPattern,
      `$1\n      "config": {\n        "buildOption": {\n          "sourceOption": {\n            "workers": [\n              "${workerScriptRelativePath}"\n            ]\n          }\n        }\n      }\n    }`
    );
    fs.writeFileSync(profilePath, content, 'utf8');
    console.log(`Registered worker in: ${profilePath}`);
    return;
  }

  console.error(`Error: Could not find ohosTest target in ${profilePath}.`);
  console.error('Expected a target with "name": "ohosTest" in the targets array.');
  process.exit(1);
}

// --- Main ---
function main() {
  console.log('=== Hypium Worker Script Generator ===\n');

  const args = process.argv.slice(2);
  let projectArg = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--project' && i + 1 < args.length) {
      projectArg = args[i + 1];
    }
  }

  const projectRoot = projectArg || findProjectRoot(process.cwd());
  if (!projectRoot) {
    console.error('Error: Could not find project root (build-profile.json5 not found).');
    console.error('Usage: node init-worker.js --project <project-path>');
    process.exit(1);
  }
  console.log(`Project root: ${projectRoot}`);

  const ohosTestDir = findOhosTestDir(projectRoot);
  if (!ohosTestDir) {
    console.error('Error: Could not find ohosTest directory.');
    console.error('Expected one of:');
    console.error('  <project>/src/ohosTest');
    console.error('  <project>/entry/src/ohosTest');
    process.exit(1);
  }
  console.log(`ohosTest dir: ${ohosTestDir}`);

  // Find List.test.ets for import path
  const testListCandidates = [
    path.join(ohosTestDir, 'ets', 'test', 'List.test.ets'),
    path.join(ohosTestDir, 'ets', 'test', 'List.test.ts'),
  ];
  let testListPath = null;
  for (const candidate of testListCandidates) {
    if (fs.existsSync(candidate)) {
      testListPath = candidate;
      break;
    }
  }
  if (!testListPath) {
    console.error('Error: Could not find List.test.ets in ohosTest/ets/test/.');
    console.error('Please ensure your test entry file exists.');
    process.exit(1);
  }
  console.log(`Test entry: ${testListPath}`);

  // Generate Worker script
  const workerDir = path.join(ohosTestDir, 'ets', 'worker');
  const workerFilePath = generateWorkerScript(workerDir, testListPath);

  // Register in entry/build-profile.json5
  // Worker path relative to entry/ directory, must start with ./
  const entryDir = path.join(projectRoot, 'entry');
  const workerScriptRelativePath = './' + path.relative(entryDir, workerFilePath).replace(/\\/g, '/');
  registerInBuildProfile(projectRoot, workerScriptRelativePath);

  console.log('\n=== Done! ===');
  console.log(`Worker script: ${workerFilePath}`);
  console.log(`\nNow you can use: -s executeMode parallel`);
}

main();
