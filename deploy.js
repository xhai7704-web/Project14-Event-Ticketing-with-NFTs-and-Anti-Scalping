// Deploy EventTicketing to the selected network and export address + ABI for the front end.
//   npx hardhat run scripts/deploy.js --network ganache
const fs = require("fs");
const path = require("path");
const { ethers, artifacts, network } = require("hardhat");

async function main() {
  const [deployer, gate] = await ethers.getSigners();
  console.log("Network  :", network.name);
  console.log("Deployer :", deployer.address, "(admin + organizer)");

  const c = await (await ethers.getContractFactory("EventTicketing")).deploy();
  await c.waitForDeployment();
  const address = await c.getAddress();
  console.log("Contract :", address);

  if (gate) {
    await (await c.grantRole(await c.GATE_ROLE(), gate.address)).wait();
    console.log("Gate role:", gate.address);
  }

  const artifact = await artifacts.readArtifact("EventTicketing");
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const out = path.join(__dirname, "..", "frontend", "contract.json");
  fs.writeFileSync(out, JSON.stringify({ address, chainId, abi: artifact.abi }, null, 2));
  console.log("Wrote    :", path.relative(process.cwd(), out));
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
