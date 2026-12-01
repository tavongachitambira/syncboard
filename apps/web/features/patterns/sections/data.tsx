"use client"

import { useMemo, useState } from "react"
import type { IncidentStatus, Severity } from "@workspace/shared"
import { useRowSelection } from "@workspace/ui/hooks/use-row-selection"

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@components/accordion"
import { Button } from "@components/button"
import { FilterChip, FilterGroup, FilterSummaryBar } from "@components/filter-chips"
import { LoadMore, PageSizeSelect, Pagination } from "@components/pagination"
import { SelectionBar } from "@components/selection-bar"
import { SEVERITY_LABEL, SeverityBadge, StatusBadge } from "@components/status"
import {
  Table,
  TableBody,
  TableCell,
  TableDensityControl,
  TableEmpty,
  TableError,
  TableHead,
  TableHeader,
  TableLoading,
  TableRow,
  TableSelectCell,
  TableSelectHead,
  nextSortDirection,
} from "@components/table"
import { Tabs, TabsContent, TabsList, TabsMobilePicker, TabsTrigger } from "@components/tabs"
import { DemoLabel, DemoRow, PatternBlock, PatternGroup } from "../pattern-block"

type Row = {
  id: string
  title: string
  severity: Severity
  status: IncidentStatus
  owner: string
  opened: string
}

const ROWS: readonly Row[] = [
  { id: "INC-248", title: "Checkout latency spike", severity: "HIGH", status: "INVESTIGATING", owner: "Priya Nair", opened: "2026-11-27" },
  { id: "INC-247", title: "Payments webhook retries failing", severity: "CRITICAL", status: "MITIGATING", owner: "Tomás Ruiz", opened: "2026-11-27" },
  { id: "INC-246", title: "Search index 40 minutes behind", severity: "MEDIUM", status: "OPEN", owner: "Amara Okafor", opened: "2026-11-26" },
  { id: "INC-245", title: "Avatar uploads time out on mobile", severity: "LOW", status: "OPEN", owner: "Jun Park", opened: "2026-11-26" },
  { id: "INC-244", title: "EU region read replica lag", severity: "HIGH", status: "RESOLVED", owner: "Priya Nair", opened: "2026-11-25" },
  { id: "INC-243", title: "Password reset emails delayed", severity: "MEDIUM", status: "RESOLVED", owner: "Sofia Marin", opened: "2026-11-24" },
  { id: "INC-242", title: "Dashboard charts blank in Safari", severity: "LOW", status: "RESOLVED", owner: "Jun Park", opened: "2026-11-23" },
]

const SEVERITY_ORDER: Record<Severity, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 }
const SEVERITIES: readonly Severity[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW"]

type Direction = ReturnType<typeof nextSortDirection>
type SortKey = "title" | "severity" | "opened"
type View = "data" | "loading" | "empty" | "error"
type Density = "compact" | "default" | "comfortable" | "spacious"

const VIEWS: readonly { id: View; label: string }[] = [
  { id: "data", label: "Data" },
  { id: "loading", label: "Loading" },
  { id: "empty", label: "Empty" },
  { id: "error", label: "Error" },
]

function IncidentTable() {
  const [view, setView] = useState<View>("data")
  const [density, setDensity] = useState<Density>("compact")
  const [chosen, setChosen] = useState<ReadonlySet<Severity>>(new Set())
  const [sort, setSort] = useState<{ key: SortKey; direction: Direction }>({
    key: "opened",
    direction: null,
  })

  const rows = useMemo(() => {
    const filtered = ROWS.filter((row) => chosen.size === 0 || chosen.has(row.severity))
    if (!sort.direction) return filtered
    const factor = sort.direction === "asc" ? 1 : -1
    return [...filtered].sort((a, b) => {
      if (sort.key === "severity") {
        return (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]) * factor
      }
      return a[sort.key].localeCompare(b[sort.key]) * factor
    })
  }, [chosen, sort])

  const selection = useRowSelection(
    rows.map((row) => row.id),
    { total: ROWS.length }
  )

  const shown: View = view === "data" && rows.length === 0 ? "empty" : view
  const columns = 6

  function sortProps(key: SortKey) {
    return {
      sortable: true,
      sortDirection: sort.key === key ? sort.direction : null,
      onSortChange: () =>
        setSort({
          key,
          direction: nextSortDirection(sort.key === key ? sort.direction : null),
        }),
    }
  }

  function toggleSeverity(severity: Severity) {
    const next = new Set(chosen)
    if (next.has(severity)) next.delete(severity)
    else next.add(severity)
    setChosen(next)
    selection.clear()
  }

  return (
    <div className="flex flex-col gap-3">
      <DemoRow className="justify-between">
        <div role="group" aria-label="Table state" className="flex flex-wrap gap-1">
          {VIEWS.map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant={view === item.id ? "secondary" : "outline"}
              aria-pressed={view === item.id}
              onClick={() => setView(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </div>
        <TableDensityControl value={density} onValueChange={setDensity} />
      </DemoRow>

      <FilterGroup label="Severity">
        {SEVERITIES.map((severity) => (
          <FilterChip
            key={severity}
            selected={chosen.has(severity)}
            count={ROWS.filter((row) => row.severity === severity).length}
            onClick={() => toggleSeverity(severity)}
          >
            {SEVERITY_LABEL[severity]}
          </FilterChip>
        ))}
      </FilterGroup>
      <FilterSummaryBar
        sticky={false}
        filters={[...chosen].map((severity) => ({
          id: severity,
          label: `Severity: ${SEVERITY_LABEL[severity]}`,
        }))}
        onRemove={(id) => toggleSeverity(id as Severity)}
        onClear={() => setChosen(new Set())}
        count={rows.length}
        total={ROWS.length}
        noun="incident"
      />

      {selection.count > 0 ? (
        <SelectionBar
          count={selection.count}
          total={ROWS.length}
          allMatching={selection.allMatching}
          noun="incident"
          onClear={selection.clear}
          onSelectAllMatching={selection.selectAllMatching}
        >
          <Button size="sm" variant="outline">
            Assign
          </Button>
          <Button size="sm" variant="outline">
            Resolve
          </Button>
        </SelectionBar>
      ) : null}

      <Table density={density} aria-label="Incidents" containerClassName="max-h-96">
        <TableHeader>
          <TableRow>
            <TableSelectHead state={selection.headerState} onToggle={selection.toggleAll} />
            <TableHead {...sortProps("title")}>Incident</TableHead>
            <TableHead {...sortProps("severity")}>Severity</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Owner</TableHead>
            <TableHead {...sortProps("opened")} numeric>
              Opened
            </TableHead>
          </TableRow>
        </TableHeader>
        {shown === "loading" ? (
          <TableLoading columns={columns} rows={5} label="Loading incidents" />
        ) : shown === "empty" ? (
          <TableEmpty
            colSpan={columns}
            variant="no-results"
            title="Nothing matches those filters"
            description="Clear the filters to see every incident."
            action={
              <Button variant="outline" onClick={() => setChosen(new Set())}>
                Clear filters
              </Button>
            }
          />
        ) : shown === "error" ? (
          <TableError
            colSpan={columns}
            title="We couldn't load incidents"
            description="Check your connection and try again."
            action={<Button onClick={() => setView("data")}>Try again</Button>}
          />
        ) : (
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={row.id}
                selected={selection.isSelected(row.id)}
                onToggleSelect={(shift) => selection.toggle(row.id, { shift })}
              >
                <TableSelectCell
                  selected={selection.isSelected(row.id)}
                  onToggle={(shift) => selection.toggle(row.id, { shift })}
                  label={`Select ${row.id}`}
                />
                <TableCell>
                  <span className="font-medium">{row.title}</span>{" "}
                  <span className="font-mono text-xs text-muted-foreground">{row.id}</span>
                </TableCell>
                <TableCell>
                  <SeverityBadge severity={row.severity} />
                </TableCell>
                <TableCell>
                  <StatusBadge status={row.status} />
                </TableCell>
                <TableCell>{row.owner}</TableCell>
                <TableCell className="text-end tabular-nums">{row.opened}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        )}
      </Table>
      <DemoLabel>
        Click anywhere on a row to select it, shift-click for a range. Sorting cycles ascending,
        descending, original order.
      </DemoLabel>
    </div>
  )
}

const MOBILE_TABS = [
  { value: "all", label: "All", count: 142 },
  { value: "open", label: "Open", count: 12 },
  { value: "investigating", label: "Investigating", count: 5 },
  { value: "mitigating", label: "Mitigating", count: 2 },
  { value: "resolved", label: "Resolved", count: 120 },
  { value: "mine", label: "Assigned to me", count: 3 },
  { value: "watching", label: "Watching", count: 9 },
] as const

function TabsDemo() {
  const [picked, setPicked] = useState<string>("all")
  return (
    <div className="flex flex-col gap-4">
      <Tabs defaultValue="open">
        <TabsList aria-label="Incident views">
          <TabsTrigger value="open" count={12}>
            Open
          </TabsTrigger>
          <TabsTrigger value="mine" count={3}>
            Mine
          </TabsTrigger>
          <TabsTrigger value="resolved" count={120}>
            Resolved
          </TabsTrigger>
        </TabsList>
        <TabsContent value="open" className="text-sm text-muted-foreground">
          Twelve incidents need someone. Arrow keys move between tabs; content fades in.
        </TabsContent>
        <TabsContent value="mine" className="text-sm text-muted-foreground">
          Three are assigned to you.
        </TabsContent>
        <TabsContent value="resolved" className="text-sm text-muted-foreground">
          Resolved incidents stay searchable for a year.
        </TabsContent>
      </Tabs>
      <div className="flex flex-col gap-1">
        <DemoLabel>More than five tabs on a phone: pick from a sheet</DemoLabel>
        <TabsMobilePicker tabs={MOBILE_TABS} value={picked} onValueChange={setPicked} label="View" />
      </div>
    </div>
  )
}

function PagingDemo() {
  const [page, setPage] = useState(3)
  const [size, setSize] = useState(25)
  const [loaded, setLoaded] = useState(25)
  const [loading, setLoading] = useState(false)

  function loadMore() {
    setLoading(true)
    window.setTimeout(() => {
      setLoaded((n) => Math.min(120, n + 25))
      setLoading(false)
    }, 700)
  }

  return (
    <div className="flex flex-col gap-4">
      <DemoRow className="justify-between">
        <Pagination page={page} pageCount={12} onPageChange={setPage} />
        <PageSizeSelect value={size} onValueChange={setSize} />
      </DemoRow>
      <LoadMore loaded={loaded} total={120} onLoadMore={loadMore} loading={loading} noun="incident" />
    </div>
  )
}

export function DataDisplay() {
  return (
    <PatternGroup
      id="data"
      title="Data"
      description="Tables, filters, tabs, paging and disclosure: the dense, scannable end of the kit."
    >
      <PatternBlock
        id="data-table"
        title="Table, filters and bulk actions"
        note="32px rows (44px on touch), the whole row is the selection target, selection survives sorting and filtering, and loading keeps the real row height."
      >
        <IncidentTable />
      </PatternBlock>

      <PatternBlock
        id="tabs"
        title="Tabs"
        note="A sliding indicator, count badges, and a sheet picker when there are too many to fit."
      >
        <TabsDemo />
      </PatternBlock>

      <PatternBlock
        id="paging"
        title="Pagination and load more"
        note="Pages are real buttons with a current-page state; load more says how many are shown out of how many exist."
      >
        <PagingDemo />
      </PatternBlock>

      <PatternBlock
        id="accordion"
        title="Accordion"
        note="One open at a time; the panel animates its real height and the chevron turns."
      >
        <Accordion type="single" collapsible defaultValue="severity">
          <AccordionItem value="severity">
            <AccordionTrigger>How is severity decided?</AccordionTrigger>
            <AccordionContent>
              Whoever opens the incident proposes a severity; the owner can change it and every
              change is on the timeline.
            </AccordionContent>
          </AccordionItem>
          <AccordionItem value="owner">
            <AccordionTrigger>What does an owner do?</AccordionTrigger>
            <AccordionContent>
              Owns the next update. There is always exactly one owner per open incident.
            </AccordionContent>
          </AccordionItem>
          <AccordionItem value="resolve">
            <AccordionTrigger>When is an incident resolved?</AccordionTrigger>
            <AccordionContent>
              When customer impact has ended. Follow-up work lives in the postmortem.
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </PatternBlock>
    </PatternGroup>
  )
}
