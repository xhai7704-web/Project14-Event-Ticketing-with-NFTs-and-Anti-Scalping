require("@nomicfoundation/hardhat-toolbox");
const { subtask } = require("hardhat/config");
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");

// Optional fallback: compile with the pure-JS compiler (npm package "solc") when
// binaries.soliditylang.org is unreachable. Enable with:  USE_SOLCJS=1 npx hardhat compile
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, hre, runSuper) => {
  if (process.env.USE_SOLCJS && args.solcVersion === "0.8.24") {
    return {
      compilerPath: require.resolve("solc/soljson.js"),
      isSolcJs: true,
      version: "0.8.24",
      longVersion: "0.8.24+commit.e11b9ed9",
    };
  }
  return runSuper();
});

// Ganache GUI default: http://127.0.0.1:7545 (chain id 1337). Ganache CLI default port is 8545.
const GANACHE_URL = process.env.GANACHE_URL || "http://127.0.0.1:7545";
const GANACHE_CHAIN_ID = Number(process.env.GANACHE_CHAIN_ID || 1337);

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris", // widest compatibility with Ganache
    },
  },
  networks: {
    // No "accounts" key: Hardhat uses the unlocked accounts that Ganache exposes.
    ganache: { url: GANACHE_URL, chainId: GANACHE_CHAIN_ID },
  },
  gasReporter: {
    enabled: !!process.env.REPORT_GAS,
    currency: "USD",
    noColors: true,
    outputFile: process.env.REPORT_GAS ? "docs/gas-reporter-output.txt" : undefined,
  },
  paths: { artifacts: "./artifacts", sources: "./contracts", tests: "./test" },
};
