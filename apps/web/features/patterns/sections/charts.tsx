"use client"

import { BarChart, LineChart, MetricCard, RankedBars, Sparkline } from "@components/chart"
import { DemoLabel, DemoRow, PatternBlock, PatternGroup } from "../pattern-block"

const DAYS = Array.from({ length: 14 }, (_, index) => `Nov ${17 + index}`)
const OPENED = [4, 6, 5, 8, 7, 3, 2, 6, 9, 7, 5, 8, 4, 6]
const RESOLVED = [3, 5, 6, 6, 7, 4, 3, 5, 7, 8, 6, 7, 5, 6]
const OPEN_TREND = [14, 15, 14, 16, 16, 15, 14, 14, 16, 17, 16, 14, 13, 12]
const TTR_TREND = [31, 33, 30, 36, 35, 34, 33, 36, 39, 41, 38, 37, 40, 38]

const WEEKS = ["Nov 3", "Nov 10", "Nov 17", "Nov 24"]

export function Charts() {
  return (
    <PatternGroup
      id="charts"
      title="Charts"
      description="Fixed-order categorical colours (validated for colour-blindness in both themes), a legend for every multi-series chart, and a table view for every chart."
    >
      <PatternBlock
        id="metric-cards"
        title="Metric cards"
        note="Good news is a check and green text, bad news is an arrow and amber text, never red. “Good” depends on the metric: fewer open incidents is good."
      >
        <div className="grid gap-within sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            label="Open incidents"
            value="12"
            delta={-0.143}
            deltaLabel="vs last week"
            goodWhen="down"
            spark={OPEN_TREND}
            sparkLabel="Open incidents, last 14 days"
          />
          <MetricCard
            label="Median time to resolve"
            value="38 min"
            delta={0.124}
            deltaLabel="vs last week"
            goodWhen="down"
            spark={TTR_TREND}
            sparkLabel="Median time to resolve, last 14 days"
          />
          <MetricCard
            label="Resolved this week"
            value="41"
            delta={0.051}
            deltaLabel="vs last week"
            goodWhen="up"
            spark={RESOLVED}
            sparkLabel="Resolved per day, last 14 days"
          />
          <MetricCard label="Pages sent" value="—" loading />
        </div>
        <DemoRow className="gap-4">
          <Sparkline values={OPEN_TREND} label="Open incidents trend" />
          <DemoLabel>A sparkline has a text label and no axes; it shows shape, not values.</DemoLabel>
        </DemoRow>
      </PatternBlock>

      <PatternBlock
        id="line-chart"
        title="Line chart"
        note="Two series, each also named in the legend. Click a legend entry to hide a series; hover or use arrow keys for the crosshair. Plot height follows the data’s slope."
      >
        <LineChart
          title="Incidents per day"
          description="Opened and resolved, last 14 days"
          labels={DAYS}
          series={[
            { id: "opened", label: "Opened", values: OPENED },
            { id: "resolved", label: "Resolved", values: RESOLVED },
          ]}
          unit="incidents"
          baseline="zero"
        />
        <LineChart
          title="Median time to resolve"
          description="Minutes, last 14 days (single series, axis does not start at zero)"
          labels={DAYS}
          series={[{ id: "ttr", label: "Minutes", values: TTR_TREND }]}
          unit="min"
          baseline="auto"
          area
        />
      </PatternBlock>

      <PatternBlock
        id="bar-chart"
        title="Bar and ranked bars"
        note="Bars are at most 24px wide with a rounded data end and a square baseline. Ranked bars put the label next to the value so nothing needs a legend."
      >
        <BarChart
          title="Incidents by team"
          description="Per week, stacked"
          labels={WEEKS}
          series={[
            { id: "platform", label: "Platform", values: [5, 4, 6, 5] },
            { id: "payments", label: "Payments", values: [4, 5, 3, 6] },
            { id: "search", label: "Search", values: [6, 5, 7, 4] },
            { id: "mobile", label: "Mobile", values: [2, 3, 2, 4] },
          ]}
          stacked
          unit="incidents"
        />
        <RankedBars
          label="Incidents by service, last 30 days"
          items={[
            { id: "checkout", label: "Checkout", value: 19 },
            { id: "api", label: "API gateway", value: 14 },
            { id: "search", label: "Search", value: 11 },
            { id: "payments", label: "Payments", value: 9 },
            { id: "notifications", label: "Notifications", value: 6 },
          ]}
        />
      </PatternBlock>
    </PatternGroup>
  )
}
