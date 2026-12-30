import * as fs from "fs";
import * as path from "path";
import { loadSkillFile } from "../../../src/core/skillLoader";
import { evaluateGate, type GateConfig, type GateFacts } from "../../../src/core/gate";

const skillsDir = path.join(__dirname, "../../../src/domains/financial/skills");
const buffettSkill = loadSkillFile(path.join(skillsDir, "buffett-value.md"));
const buffettBearSkill = loadSkillFile(path.join(skillsDir, "buffett-bear.md"));
const longTermSkill = loadSkillFile(path.join(skillsDir, "long-term-quality.md"));

const gate = buffettSkill.frontmatter.gate as GateConfig;
const bearGate = buffettBearSkill.frontmatter.gate as GateConfig;

const now = new Date("2026-10-28T21:30:00Z");
const DAY = 86_400_000;
const facts = (over: Partial<GateFacts> = {}): GateFacts => ({
  now,
  rsi: 55,
  price: 100,
  lastRunAt: new Date(now.getTime() - 2 * DAY),
  lastRunPrice: 100,
  lastRunRsi: 54,
  inputsUpdatedAfterLastRun: false,
  ...over,
});

describe("buffett-value and buffett-bear standalone strategies", () => {
  it("keeps long-term-quality.md untouched as a separate strategy", () => {
    expect(longTermSkill.frontmatter.name).toBe("long-term-quality");
    expect(longTermSkill.frontmatter.references).toEqual(["quality-bar"]);
    expect(buffettSkill.frontmatter.name).toBe("buffett-value");
    expect(buffettSkill.frontmatter.references).toEqual(["quality-bar", "buffett-playbook"]);
  });

  it("uses a patient Omaha gate: 14-day backstop, 8% price move, fat-pitch rsiBelow 38, and NO rsiAbove sell trigger", () => {
    expect(gate.rsiBelow).toBe(38);
    expect(gate.rsiAbove).toBeUndefined();
    expect(gate.minRsiMoveToRerun).toBe(5);
    expect(gate.priceMovePct).toBe(8);
    expect(gate.maxAgeDays).toBe(14);
    expect(gate.inputsUpdated).toBe(true);

    // Overbought RSI (e.g. 76) on a quiet price move does NOT trigger buffett-value
    expect(evaluateGate(gate, facts({ rsi: 76, lastRunRsi: 68 })).run).toBe(false);

    // Fat-pitch pullback (RSI 32 from 54), 8%+ price move, updated Morningstar/brain file, or 14d age DO trigger
    expect(evaluateGate(gate, facts({ rsi: 32, lastRunRsi: 54 })).run).toBe(true);
    expect(evaluateGate(gate, facts({ price: 91 })).run).toBe(true);
    expect(evaluateGate(gate, facts({ inputsUpdatedAfterLastRun: true })).run).toBe(true);
    expect(evaluateGate(gate, facts({ lastRunAt: new Date(now.getTime() - 15 * DAY) })).run).toBe(true);
  });

  it("loads quality-bar, buffett-playbook, compounder-metrics, data-quality, and calibration in buffett-value.md", () => {
    expect(buffettSkill.frontmatter.verdict).toBe(true);
    expect(buffettSkill.frontmatter.requires).toEqual([
      "quote",
      "fundamentals",
      "brain",
      "data-quality",
      "compounder-metrics",
      "calibration",
    ]);

    for (const ref of buffettSkill.frontmatter.references ?? []) {
      const refPath = path.join(skillsDir, "references", `${ref}.md`);
      expect(fs.existsSync(refPath)).toBe(true);
    }

    const playbook = fs.readFileSync(path.join(skillsDir, "references", "buffett-playbook.md"), "utf8");
    expect(playbook).toContain("The Essays of Warren Buffett");
    expect(playbook).toContain("The Warren Buffett Way");
    expect(playbook).toContain("Owner Earnings");
    expect(playbook).toContain("Capital Allocation");
    expect(playbook).toContain("Margin of Safety");
    expect(playbook).toContain("Calibration & Expectations Discipline");

    const qualityBar = fs.readFileSync(path.join(skillsDir, "references", "quality-bar.md"), "utf8");
    expect(qualityBar).toContain("## Long-term quality bar (long-term-quality.md)");
    expect(qualityBar).toContain("## Swing-trading eligibility (swing-trading-large-cap.md)");
    expect(qualityBar).toContain("## Buffett value bar (buffett-value.md)");
    expect(qualityBar).toContain("## Compounder & forensic tolerances");

    expect(buffettSkill.body).toContain("capitalAllocation");
    expect(buffettSkill.body).toContain("debtToEquity");
    expect(buffettSkill.body).toContain("priceToFairValue");
    expect(buffettSkill.body).toContain("COMPOUNDER-METRICS");
    expect(buffettSkill.body).toContain("DATA-QUALITY");
    expect(buffettSkill.body).toContain("CALIBRATION");
    expect(buffettSkill.body).toContain("## Checkpoints");
    expect(buffettSkill.body).toContain("VERDICT: <BUY|SELL|HOLD|NONE>");
  });

  it("configures buffett-bear.md with forensic-inversion rubric, compounder-metrics context, and 30d/10% gate", () => {
    expect(buffettBearSkill.frontmatter.name).toBe("buffett-bear");
    expect(buffettBearSkill.frontmatter.domain).toBe("financial");
    expect(buffettBearSkill.frontmatter.verdict).toBe(true);
    expect(buffettBearSkill.frontmatter.requires).toEqual([
      "quote",
      "fundamentals",
      "brain",
      "data-quality",
      "compounder-metrics",
    ]);
    expect(buffettBearSkill.frontmatter.references).toEqual(["quality-bar", "forensic-inversion"]);
    expect(bearGate).toEqual({
      priceMovePct: 10,
      maxAgeDays: 30,
      inputsUpdated: true,
    });

    for (const ref of buffettBearSkill.frontmatter.references ?? []) {
      const refPath = path.join(skillsDir, "references", `${ref}.md`);
      expect(fs.existsSync(refPath)).toBe(true);
    }

    // Quiet day within 30d (<10% move) skips buffett-bear; >=10% move or >30d age runs it
    expect(evaluateGate(bearGate, facts({ price: 105, lastRunAt: new Date(now.getTime() - 10 * DAY) })).run).toBe(false);
    expect(evaluateGate(bearGate, facts({ price: 111, lastRunAt: new Date(now.getTime() - 10 * DAY) })).run).toBe(true);
    expect(evaluateGate(bearGate, facts({ price: 100, lastRunAt: new Date(now.getTime() - 31 * DAY) })).run).toBe(true);
    expect(buffettBearSkill.body).toContain("VERDICT: <BUY|SELL|HOLD|NONE>");
  });
});
