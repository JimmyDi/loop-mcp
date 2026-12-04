import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gitEnv, root } from "./sensitive-history.js";

const image =
  "ghcr.io/gitleaks/gitleaks:v8.24.2@sha256:b5918eb91b8d2473cec722f066abb4352e4ffdc4ec9f4283ec143aba9ec9ebc4";

export const scanSecrets = (args, input) => {
  const invocation = [
    ...args,
    "--config=.gitleaks.toml",
    "--redact=100",
    "--no-banner",
    "--ignore-gitleaks-allow",
    "--exit-code=3",
  ];
  const options = { cwd: root, input, env: gitEnv, stdio: ["pipe", "ignore", "ignore"] };
  const result =
    process.env.LOOP_MCP_SCAN_DOCKER === "1"
      ? spawnSync(
          "docker",
          [
            "run",
            "--rm",
            "-i",
            "--network=none",
            "--mount",
            `type=bind,source=${fileURLToPath(root)},target=/scan,readonly`,
            "--workdir=/scan",
            "--env=GIT_CONFIG_COUNT=1",
            "--env=GIT_CONFIG_KEY_0=safe.directory",
            "--env=GIT_CONFIG_VALUE_0=/scan",
            "--env=GIT_NO_REPLACE_OBJECTS=1",
            image,
            ...invocation,
          ],
          options,
        )
      : spawnSync("gitleaks", invocation, options);
  if (result.error || (result.status !== 0 && result.status !== 3)) {
    throw new Error(
      "Gitleaks unavailable or failed. Check the scanner installation and configuration.",
    );
  }
  return result.status === 3;
};
