import { Banner } from '@/components/ui';

const PILOT_PLAN: [string, string, string][] = [
  ['Week 1', 'Baseline canteen audit', 'Recipe sheets, quantities and costs for the most-ordered dishes.'],
  ['Week 2', 'Co-design 2 or 3 swaps with cooks', 'Standard recipes, cost per plate, video and cook credit.'],
  ['Week 3', 'A/B test', 'Serve swapped and original dishes on comparable days; record sales and plate waste.'],
  ['Week 4', 'Survey about 100 students', 'Anonymous taste and "would choose again" ratings.'],
  ['Weeks 5-6', 'Analyse', 'Compare with v3 ranges and recalibrate the uncertainty bands.'],
];

export function About() {
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-xl font-extrabold tracking-tight">Making every canteen plate count</h2>
        <p className="mt-2 text-[15px] leading-relaxed">
          Nutrition intelligence for institutional food. Hostel and PG students eat canteen food two to three times a day, but menus are planned on cost and habit, and nobody measures protein, iron and fibre per plate. PoshanPlate fixes the menu, not the individual.
        </p>
        <p className="mt-2 text-[15px] font-semibold text-leaf-600">
          The success of a nutritious plate is not just measured by what is served, but also by what is actually consumed.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <LayerBox layer="Layer 1" title="Poshan Score Engine" body="Menu and cost in, a 0-100 score for protein, iron and fibre out, with a range, nutrition per rupee and swap suggestions." />
        <LayerBox layer="Layer 2" title="Community Recipe Bank" body="Swaps that are real regional dishes, with preparation notes, cost and the cook credited where consent is given." />
        <LayerBox layer="Layer 3" title="PoshanVoice" body="Anonymous student feedback by QR code, real-time dashboards, intelligent alerts and corrective actions, closing the loop from kitchen to plate." />
        <LayerBox layer="Layer 4" title="Pilot impact dashboard" body="Before-and-after measurement of nutrition, cost, acceptance and plate waste for the proposed 4-6 week canteen pilot." />
      </div>

      <h2 className="text-xl font-extrabold tracking-tight">How the score works</h2>
      <ul className="list-disc pl-5 space-y-1.5 text-[15px] leading-relaxed">
        <li>Each nutrient is compared with one third of the daily ICMR-NIN 2020 requirement and capped at 100.</li>
        <li>Score = 0.70 × average + 0.30 × weakest nutrient, so one strong nutrient cannot hide a gap.</li>
        <li>Data confidence (audited ±5%, recipe ±15%, modelled ±25%) gives a Low to High range.</li>
        <li>A swap is confirmed only if the new dish's Low beats the old dish's High, and gains under 3 points are not recommended.</li>
        <li>Student popularity never changes the Poshan Score formula. Acceptance is tracked separately.</li>
      </ul>

      <h2 className="text-xl font-extrabold tracking-tight">Proposed 4-6 week pilot</h2>
      <ol className="flex flex-col gap-2">
        {PILOT_PLAN.map(([week, title, body]) => (
          <li key={week} className="pp-card p-3 flex gap-3">
            <b className="shrink-0 w-[74px] text-leaf-600 text-[13px]">{week}</b>
            <div>
              <strong className="text-sm">{title}</strong>
              <p className="pp-fine mt-0.5">{body}</p>
            </div>
          </li>
        ))}
      </ol>

      <Banner tone="warn">
        <b>Honest limits.</b> All dish values and costs are modelled, not measured. The pilot has not been run. Climate indices are illustrative and not yet validated. PoshanVoice does not independently verify food safety — it flags complaints for human review. Anonymous duplicate prevention is best-effort per device only.
      </Banner>

      <h2 className="text-xl font-extrabold tracking-tight">Team</h2>
      <p className="pp-fine">
        Team ThinkMates, Alliance University: Suhas Bhat, Rashmika K, Vedanth J Gowda, Amrutha K. Based on Report v1.0, Poshan Score v3. Built for PROTATVA-26.
      </p>
    </div>
  );
}

function LayerBox({ layer, title, body }: { layer: string; title: string; body: string }) {
  return (
    <div className="pp-card-interactive p-4">
      <b className="text-[11px] uppercase tracking-[0.07em] text-turm-600">{layer}</b>
      <h3 className="font-display font-bold mt-0.5 text-ink">{title}</h3>
      <p className="pp-fine mt-1">{body}</p>
    </div>
  );
}
