import {
  IdempotentConsumer,
  createContext,
  runWithContext,
  type BrokerMessage,
  type MessageHandler,
} from "@workspace/chassis"
import type { Prisma } from "@workspace/db"
import { parseDomainEvent, type DomainEvent } from "@workspace/shared"

// Base for every consumer of the domain event stream. Template Method (from the
// chassis IdempotentConsumer) fixes the sequence parse -> deduplicate ->
// process -> record; this class supplies the two parts all of them share:
// reading an event off the wire, and continuing the trace of the request that
// caused it. A concrete consumer only says what it does with an event.
export abstract class EventConsumer extends IdempotentConsumer<
  DomainEvent,
  Prisma.TransactionClient
> {
  // The shape the broker subscription wants.
  readonly handler: MessageHandler = async (message) => {
    await this.handle(message)
  }

  // An event this build does not understand is acknowledged without effect; see
  // parseDomainEvent.
  protected parse(message: BrokerMessage): DomainEvent | null {
    return parseDomainEvent(message.fields["event"])
  }

  // Work done on behalf of an event joins the trace of the request that caused
  // it (new span, same trace id), and anything the consumer emits in turn
  // carries that trace on.
  protected override wrap(
    event: DomainEvent,
    run: () => Promise<boolean>
  ): Promise<boolean> {
    return runWithContext(
      createContext({ traceparent: event.traceparent }),
      run
    )
  }
}
