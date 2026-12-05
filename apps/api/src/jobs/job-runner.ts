import type { MetricsSink } from "@workspace/chassis"
import { Queue, Worker } from "bullmq"
import type { Redis } from "ioredis"
import type { Logger } from "pino"
import type { MaintenanceTask } from "./maintenance-tasks.js"

export type JobRunnerOptions = {
  // Dedicated connection that retries forever (see createQueueConnection).
  connection: Redis
  tasks: readonly MaintenanceTask[]
  logger: Logger
  metrics: MetricsSink
  queueName?: string
}

// Task queue (system-design-primer): work that should not run inside a request
// and should survive a restart goes onto a queue, and whichever instance is
// free takes it. Tasks are scheduled by BullMQ, not by a timer in each process,
// so running ten instances does not run each job ten times.
export class JobRunner {
  private queue: Queue | undefined
  private worker: Worker | undefined

  constructor(private readonly options: JobRunnerOptions) {}

  async start(): Promise<void> {
    const { connection, tasks, logger, metrics } = this.options
    const name = this.options.queueName ?? "maintenance"

    const queue = new Queue(name, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 5_000 },
        removeOnComplete: { age: 60 * 60, count: 100 },
        removeOnFail: { age: 7 * 24 * 60 * 60 },
      },
    })

    // Keyed by task name: every instance registers the same schedulers, which
    // is idempotent, so each schedule exists exactly once.
    for (const task of tasks) {
      await queue.upsertJobScheduler(
        task.name,
        { every: task.everyMs },
        { name: task.name }
      )
    }

    const worker = new Worker(name, (job) => this.run(job.name), {
      connection,
      concurrency: 1,
    })
    worker.on("failed", (job, error) => {
      metrics.count("jobs_total", {
        job: job?.name ?? "unknown",
        outcome: "failed",
      })
      logger.error({ error, job: job?.name }, "job failed")
    })
    worker.on("error", (error) => {
      logger.error({ error }, "job worker error")
    })

    this.queue = queue
    this.worker = worker
  }

  // Queues a task to run now, in addition to its schedule. False for a name no
  // task has.
  async trigger(name: string): Promise<boolean> {
    if (!this.options.tasks.some((task) => task.name === name)) return false
    await this.queue?.add(name, {})
    return true
  }

  names(): string[] {
    return this.options.tasks.map((task) => task.name)
  }

  // Waits for the job being run to finish, then closes.
  async stop(): Promise<void> {
    await this.worker?.close()
    await this.queue?.close()
  }

  private async run(name: string): Promise<Record<string, number>> {
    const { logger, metrics } = this.options
    const task = this.options.tasks.find((candidate) => candidate.name === name)
    if (task === undefined) return { unknown: 1 }

    const startedAt = performance.now()
    const result = await task.run()
    const seconds = (performance.now() - startedAt) / 1000

    metrics.observe("job_duration_seconds", seconds, { job: name })
    metrics.count("jobs_total", { job: name, outcome: "completed" })
    logger.info({ job: name, seconds, result }, "job completed")
    return result
  }
}
