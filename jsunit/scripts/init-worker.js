/*
 * Copyright (c) 2026 Huawei Device Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

const fs = require('fs');
const path = require('path');

// --- Configuration ---
const WORKER_TEMPLATE = `import { MessageEvents, ThreadWorkerGlobalScope, worker } from '@kit.ArkTS';
import { Hypium } from '@ohos/hypium';
import { abilityDelegatorRegistry } from '@kit.TestKit';
import testsuite from '../test/List.test';

const workerPort: ThreadWorkerGlobalScope = worker.workerPort;
const abilityDelegator = abilityDelegatorRegistry.getAbilityDelegator();

interface DelegatorArgs {
  parameters: Record<string, string>;
  bundleName?: string;
  testCaseNames?: string;
  testRunnerClassName?: string;
  moduleName?: string;
}

workerPort.onmessage = (e: MessageEvents) => {
  let rawArgs: DelegatorArgs | null = e.data.abilityDelegatorArguments as DelegatorArgs | null;
  let parameters: Record<string, string> = (e.data.parameters as Record<string, string>) ?? {};
  let abilityDelegatorArguments: DelegatorArgs = rawArgs ?? { parameters: parameters };
  if (abilityDelegatorArguments.parameters === undefined || abilityDelegatorArguments.parameters === null) {
    abilityDelegatorArguments.parameters = parameters;
  }
  Hypium.hypiumParallelWorkerTest(
    abilityDelegator,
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
 * Find the project root by searching for build-profile.json5 + hvigorfile.ts.
 * Returns the app-level root (not module-level), ensuring consistent path semantics.
 */
function findProjectRoot(startDir) {
  let dir = startDir;
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, 'build-profile.json5')) &&
        fs.existsSync(path.join(dir, 'hvigorfile.ts'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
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
 * Try each regex pattern to inject worker registration into build-profile content.
 * Returns modified content string, or null if no pattern matched.
 */
function appendToExistingWorkers(content, workerScriptRelativePath) {
  const pattern = /("name"\s*:\s*"ohosTest"[\s\S]*?"sourceOption"\s*:\s*\{[\s\S]*?"workers"\s*:\s*\[)([^\]]*)(\])/;
  const match = content.match(pattern);
  if (!match) {
    return null;
  }
  if (match[2].includes(workerScriptRelativePath)) {
    return content;
  }
  return content.replace(pattern, (m, before, existing, after) => {
    const trimmed = existing.trim();
    const sep = trimmed ? ',\n              ' : '\n              ';
    return before + trimmed + sep + '"' + workerScriptRelativePath + '"' + after;
  });
}

function tryRegisterPattern(content, workerScriptRelativePath) {
  // Case A: sourceOption.workers already exists → append to array
  const appended = appendToExistingWorkers(content, workerScriptRelativePath);
  if (appended !== null) {
    return appended;
  }

  // Case A2a: empty sourceOption: {} → fill with workers
  const emptySourceOption = /("name"\s*:\s*"ohosTest"[\s\S]*?"sourceOption"\s*:\s*\{)\s*\}/;
  if (emptySourceOption.test(content)) {
    return content.replace(
      emptySourceOption,
      '$1\n            "workers": [\n              "' + workerScriptRelativePath + '"\n            ]\n          }'
    );
  }

  // Case A2b: sourceOption has content but no workers → prepend workers
  const sourceOptionNoWorkers = /("name"\s*:\s*"ohosTest"[\s\S]*?"sourceOption"\s*:\s*\{)/;
  if (sourceOptionNoWorkers.test(content)) {
    return content.replace(
      sourceOptionNoWorkers,
      '$1\n            "workers": [\n              "' + workerScriptRelativePath + '"\n            ],'
    );
  }

  // Case B: empty buildOption: "buildOption": {} (check before Case C)
  const emptyBuildOptionPattern = /("name"\s*:\s*"ohosTest"[\s\S]*?"buildOption"\s*:\s*\{)\s*\}/;
  if (emptyBuildOptionPattern.test(content)) {
    return content.replace(
      emptyBuildOptionPattern,
      '$1\n          "sourceOption": {\n            "workers": [\n              "' + workerScriptRelativePath + '"\n            ]\n          }\n        }'
    );
  }

  // Case C: buildOption with content but no sourceOption
  const buildOptionPattern = /("name"\s*:\s*"ohosTest"[\s\S]*?"buildOption"\s*:\s*\{)/;
  if (buildOptionPattern.test(content)) {
    return content.replace(
      buildOptionPattern,
      '$1\n          "sourceOption": {\n            "workers": [\n              "' + workerScriptRelativePath + '"\n            ]\n          },'
    );
  }

  // Case D: config exists but no buildOption
  const configNoBuildOption = /("name"\s*:\s*"ohosTest",\s*"config"\s*:\s*\{)/;
  if (configNoBuildOption.test(content)) {
    return content.replace(
      configNoBuildOption,
      '$1\n        "buildOption": {\n          "sourceOption": {\n            "workers": [\n              "' + workerScriptRelativePath + '"\n            ]\n          }\n        }'
    );
  }

  // Case E: no config at all
  const noConfigPattern = /(\{\s*"name"\s*:\s*"ohosTest"\s*,?\s*)\}/;
  if (noConfigPattern.test(content)) {
    return content.replace(
      noConfigPattern,
      '$1\n      "config": {\n        "buildOption": {\n          "sourceOption": {\n            "workers": [\n              "' + workerScriptRelativePath + '"\n            ]\n          }\n        }\n      }\n    }'
    );
  }

  return null;
}

/**
 * Find the module-level build-profile.json5 that contains an ohosTest target.
 */
function findBuildProfilePath(projectRoot) {
  const candidates = [
    path.join(projectRoot, 'entry', 'build-profile.json5'),
    path.join(projectRoot, 'build-profile.json5'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const content = fs.readFileSync(candidate, 'utf8');
      if (content.includes('"ohosTest"')) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Register the Worker script in module-level build-profile.json5.
 */
function registerInBuildProfile(projectRoot, workerScriptRelativePath) {
  const profilePath = findBuildProfilePath(projectRoot);
  if (!profilePath) {
    console.error('Error: Could not find build-profile.json5 with ohosTest target.');
    console.error('Checked: entry/build-profile.json5, build-profile.json5');
    process.exit(1);
  }

  let content = fs.readFileSync(profilePath, 'utf8');

  if (content.includes(WORKER_FILENAME)) {
    console.log('Worker already registered in: ' + profilePath);
    return;
  }

  const updated = tryRegisterPattern(content, workerScriptRelativePath);
  if (updated === null) {
    console.error('Error: Could not find ohosTest target in ' + profilePath);
    console.error('Expected a target with "name": "ohosTest" in the targets array.');
    process.exit(1);
  }

  fs.writeFileSync(profilePath, updated, 'utf8');
  console.log('Registered worker in: ' + profilePath);
}

// --- Main ---
function findTestListPath(ohosTestDir) {
  const candidates = [
    path.join(ohosTestDir, 'ets', 'test', 'List.test.ets'),
    path.join(ohosTestDir, 'ets', 'test', 'List.test.ts'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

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
    console.error('Error: Could not find project root (build-profile.json5 + hvigorfile.ts not found).');
    console.error('Usage: node init-worker.js --project <project-path>');
    process.exit(1);
  }
  console.log('Project root: ' + projectRoot);

  const ohosTestDir = findOhosTestDir(projectRoot);
  if (!ohosTestDir) {
    console.error('Error: Could not find ohosTest directory.');
    process.exit(1);
  }
  console.log('ohosTest dir: ' + ohosTestDir);

  const testListPath = findTestListPath(ohosTestDir);
  if (!testListPath) {
    console.error('Error: Could not find List.test.ets in ohosTest/ets/test/.');
    process.exit(1);
  }
  console.log('Test entry: ' + testListPath);

  const workerDir = path.join(ohosTestDir, 'ets', 'worker');
  const workerFilePath = generateWorkerScript(workerDir, testListPath);

  const profilePath = findBuildProfilePath(projectRoot);
  if (!profilePath) {
    console.error('Error: Could not find build-profile.json5 with ohosTest target.');
    process.exit(1);
  }
  const moduleDir = path.dirname(profilePath);
  const workerScriptRelativePath = './' + path.relative(moduleDir, workerFilePath).replace(/\\/g, '/');
  registerInBuildProfile(projectRoot, workerScriptRelativePath);

  console.log('\n=== Done! ===');
  console.log('Worker script: ' + workerFilePath);
  console.log('\nNow you can use: -s executeMode parallel');
}

main();
