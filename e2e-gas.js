// End-to-end scenario on a live node (Ganache) + gas cost of every main function.
//   npx hardhat run scripts/e2e-gas.js --network ganache
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");

const rows = [];
async function measure(label, txPromise) {
  const r = await (await txPromise).wait();
  rows.push({ label, gas: r.gasUsed, gasPrice: r.gasPrice });
  console.log(`  ${label.padEnd(34)} ${r.gasUsed.toString().padStart(8)} gas`);
  return r;
}

async function expectRevert(label, p, name) {
  try {
    await p;
  } catch (e) {
    console.log(`  [OK]   ${label} -> reverted (expected ${name})`);
    return;
  }
  console.log(`  [FAIL] ${label}: transaction did not revert`);
  process.exitCode = 1;
}

async function main() {
  const [admin, gate, alice, bob, carol] = await ethers.getSigners();
  console.log(`Network: ${network.name}\n`);
  const c = await (await ethers.getContractFactory("EventTicketing")).deploy();
  await c.waitForDeployment();
  const deployTx = c.deploymentTransaction();
  const deployRcpt = await deployTx.wait();
  rows.push({ label: "deploy EventTicketing", gas: deployRcpt.gasUsed, gasPrice: deployRcpt.gasPrice });
  console.log(`  ${"deploy EventTicketing".padEnd(34)} ${deployRcpt.gasUsed.toString().padStart(8)} gas`);

  console.log("\nScenario & gas:");
  await measure("grantRole(GATE_ROLE)", c.grantRole(await c.GATE_ROLE(), gate.address));

  const now = (await ethers.provider.getBlock("latest")).timestamp;
  const price = ethers.parseEther("0.1");
  await measure("createEvent", c.createEvent({
    name: "Blockchain Meetup", price, maxSupply: 3, eventDate: now + 7 * 86400,
    maxResaleBps: 12000, royaltyBps: 1000, maxPerWallet: 2,
  }));
  await measure("buyTicket (first mint)", c.connect(alice).buyTicket(1, { value: price }));
  await measure("buyTicket (second buyer)", c.connect(bob).buyTicket(1, { value: price }));
  await measure("setSalesOpen(false)", c.setSalesOpen(1, false));
  await c.setSalesOpen(1, true);
  const resale = ethers.parseEther("0.12");
  await measure("listForResale", c.connect(alice).listForResale(1, resale));
  await measure("cancelListing", c.connect(alice).cancelListing(1));
  await c.connect(alice).listForResale(1, resale);
  await measure("buyResale", c.connect(carol).buyResale(1, { value: resale }));
  await measure("checkIn", c.connect(gate).checkIn(1));
  await measure("withdraw (organizer)", c.withdraw());

  console.log("\nExpected failures:");
  await expectRevert("wrong payment", c.connect(alice).buyTicket(1, { value: 1n }), "WrongPayment");
  await expectRevert("resale above cap", c.connect(bob).listForResale(2, ethers.parseEther("0.2")), "PriceAboveCap");
  await expectRevert("plain transfer blocked", c.connect(bob).transferFrom(bob.address, alice.address, 2), "TransfersDisabled");
  await expectRevert("double check-in", c.connect(gate).checkIn(1), "TicketAlreadyUsed");

  const md = [
    "# Gas report (measured on " + network.name + ")",
    "",
    "| Function | Gas used |",
    "|---|---:|",
    ...rows.map((r) => `| ${r.label} | ${r.gas} |`),
    "",
  ].join("\n");
  fs.mkdirSync(path.join(__dirname, "..", "docs"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, "..", "docs", "gas-report.md"), md);
  console.log("\nSaved docs/gas-report.md");
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
