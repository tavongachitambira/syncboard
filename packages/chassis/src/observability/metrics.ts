import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client"

export type Labels = Record<string, string>

// What the chassis components record into. They depend on this interface, not
// on prom-client, so a component can be used (and tested) without a registry.
export interface MetricsSink {
  count(name: string, labels?: Labels, value?: number): void
  gauge(name: string, value: number, labels?: Labels): void
  observe(name: string, value: number, labels?: Labels): void
}

export const noopMetrics: MetricsSink = {
  count: () => undefined,
  gauge: () => undefined,
  observe: () => undefined,
}

export const HTTP_DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
]

export type PrometheusOptions = {
  service: string
  // Node.js process metrics: CPU, memory, event loop lag, GC.
  collectDefaults?: boolean
  // Called when recording fails (e.g. a label set that changed between calls).
  onError?: (error: unknown) => void
}

// Metrics are created on first use from the labels of that first call, so call
// sites stay one-liners. prom-client requires a metric's label names to stay
// the same afterwards.
export class PrometheusMetrics implements MetricsSink {
  readonly registry = new Registry()

  private readonly counters = new Map<string, Counter>()
  private readonly gauges = new Map<string, Gauge>()
  private readonly histograms = new Map<string, Histogram>()
  private readonly help = new Map<string, string>()
  private readonly buckets = new Map<string, number[]>()

  constructor(private readonly options: PrometheusOptions) {
    this.registry.setDefaultLabels({ service: options.service })
    if (options.collectDefaults ?? true) {
      collectDefaultMetrics({ register: this.registry })
    }
  }

  get contentType(): string {
    return this.registry.contentType
  }

  render(): Promise<string> {
    return this.registry.metrics()
  }

  // Optional: gives a metric a real HELP line and, for histograms, buckets.
  // Call before the first observation.
  describe(name: string, help: string, buckets?: number[]): void {
    this.help.set(name, help)
    if (buckets !== undefined) this.buckets.set(name, buckets)
  }

  count(name: string, labels: Labels = {}, value = 1): void {
    this.record(() => this.counter(name, labels).inc(labels, value))
  }

  gauge(name: string, value: number, labels: Labels = {}): void {
    this.record(() => this.gaugeFor(name, labels).set(labels, value))
  }

  observe(name: string, value: number, labels: Labels = {}): void {
    this.record(() => this.histogram(name, labels).observe(labels, value))
  }

  private counter(name: string, labels: Labels): Counter {
    let metric = this.counters.get(name)
    if (metric === undefined) {
      metric = new Counter({
        name,
        help: this.help.get(name) ?? name,
        labelNames: Object.keys(labels),
        registers: [this.registry],
      })
      this.counters.set(name, metric)
    }
    return metric
  }

  private gaugeFor(name: string, labels: Labels): Gauge {
    let metric = this.gauges.get(name)
    if (metric === undefined) {
      metric = new Gauge({
        name,
        help: this.help.get(name) ?? name,
        labelNames: Object.keys(labels),
        registers: [this.registry],
      })
      this.gauges.set(name, metric)
    }
    return metric
  }

  private histogram(name: string, labels: Labels): Histogram {
    let metric = this.histograms.get(name)
    if (metric === undefined) {
      const buckets = this.buckets.get(name)
      metric = new Histogram({
        name,
        help: this.help.get(name) ?? name,
        labelNames: Object.keys(labels),
        registers: [this.registry],
        ...(buckets !== undefined && { buckets }),
      })
      this.histograms.set(name, metric)
    }
    return metric
  }

  // Measuring something must never break the thing being measured.
  private record(write: () => void): void {
    try {
      write()
    } catch (error) {
      this.options.onError?.(error)
    }
  }
}
