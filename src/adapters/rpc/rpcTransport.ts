import * as readline from 'node:readline';
import { HarnessLifecycleEmitter } from '../../core/lifecycleEvents';
import { HarnessCommand, HarnessEvent, parseHarnessCommand } from './rpcProtocol';

export interface RpcTransportOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  redirectConsole?: boolean;
  installSignalHandlers?: boolean;
  onShutdown?: (reason: 'eof' | 'sigint' | 'sigterm' | 'command') => Promise<void> | void;
}

/**
 * NDJSON stdio transport for `--mode=rpc` / `--json-stream`.
 * Guarantees stdout only ever receives valid single-line JSON `HarnessEvent` frames.
 */
export class RpcTransport {
  private readonly input: NodeJS.ReadableStream;
  private readonly output: NodeJS.WritableStream;
  private readonly shouldRedirectConsole: boolean;
  private readonly installSignalHandlers: boolean;
  private readonly onShutdown?: (reason: 'eof' | 'sigint' | 'sigterm' | 'command') => Promise<void> | void;

  private rl?: readline.Interface;
  private closed = false;
  private shutdownTriggered = false;

  private origConsoleLog?: typeof console.log;
  private origConsoleInfo?: typeof console.info;
  private origConsoleDebug?: typeof console.debug;
  private origConsoleWarn?: typeof console.warn;

  private sigintHandler?: () => void;
  private sigtermHandler?: () => void;

  constructor(options: RpcTransportOptions = {}) {
    this.input = options.input ?? process.stdin;
    this.output = options.output ?? process.stdout;
    this.shouldRedirectConsole = options.redirectConsole ?? this.output === process.stdout;
    this.installSignalHandlers = options.installSignalHandlers ?? true;
    this.onShutdown = options.onShutdown;
  }

  /**
   * Redirects `console.log/info/debug/warn` to stderr so no ANSI/library output corrupts stdout NDJSON.
   */
  isolateStdout(): void {
    if (!this.shouldRedirectConsole || this.origConsoleLog) {
      return;
    }
    this.origConsoleLog = console.log;
    this.origConsoleInfo = console.info;
    this.origConsoleDebug = console.debug;
    this.origConsoleWarn = console.warn;

    console.log = (...args: unknown[]) => console.error(...args);
    console.info = (...args: unknown[]) => console.error(...args);
    console.debug = (...args: unknown[]) => console.error(...args);
    console.warn = (...args: unknown[]) => console.error(...args);
  }

  /**
   * Restores original console methods if `isolateStdout()` was called.
   */
  restoreStdout(): void {
    if (this.origConsoleLog) {
      console.log = this.origConsoleLog;
      this.origConsoleLog = undefined;
    }
    if (this.origConsoleInfo) {
      console.info = this.origConsoleInfo;
      this.origConsoleInfo = undefined;
    }
    if (this.origConsoleDebug) {
      console.debug = this.origConsoleDebug;
      this.origConsoleDebug = undefined;
    }
    if (this.origConsoleWarn) {
      console.warn = this.origConsoleWarn;
      this.origConsoleWarn = undefined;
    }
  }

  /**
   * Emits a single-line NDJSON `HarnessEvent` to `output`.
   */
  emit(event: HarnessEvent): void {
    if (this.closed) {
      return;
    }
    try {
      this.output.write(`${JSON.stringify(event)}\n`);
    } catch {
      // Output stream closed
    }
  }

  log(level: 'info' | 'warn' | 'error' | 'debug', message: string, source?: string): void {
    this.emit({
      type: 'log',
      level,
      message,
      ...(source ? { source } : {}),
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Attaches a `HarnessLifecycleEmitter` so all internal engine events are forwarded over RPC.
   */
  attachLifecycle(emitter: HarnessLifecycleEmitter): () => void {
    const onPhase = (p: Parameters<HarnessLifecycleEmitter['emitPipelinePhase']>[0] & { timestamp: string }) => {
      this.emit({ type: 'pipeline_phase', ...p });
    };
    const onAgent = (a: Parameters<HarnessLifecycleEmitter['emitAgentUpdate']>[0] & { timestamp: string }) => {
      this.emit({ type: 'agent_update', ...a });
    };
    const onGate = (g: Parameters<HarnessLifecycleEmitter['emitHumanGateRequired']>[0] & { timestamp: string }) => {
      this.emit({ type: 'human_gate_required', ...g });
    };
    const onQuarantine = (q: Parameters<HarnessLifecycleEmitter['emitQuarantineTriggered']>[0] & { timestamp: string }) => {
      this.emit({ type: 'quarantine_triggered', ...q });
    };
    const onProposal = (s: Parameters<HarnessLifecycleEmitter['emitSelfHealingProposal']>[0] & { timestamp: string }) => {
      this.emit({ type: 'self_healing_proposal', ...s });
    };
    const onLog = (l: Parameters<HarnessLifecycleEmitter['emitLog']>[0] & { timestamp: string }) => {
      this.emit({ type: 'log', ...l });
    };

    emitter.on('pipeline_phase', onPhase);
    emitter.on('agent_update', onAgent);
    emitter.on('human_gate_required', onGate);
    emitter.on('quarantine_triggered', onQuarantine);
    emitter.on('self_healing_proposal', onProposal);
    emitter.on('log', onLog);

    return () => {
      emitter.off('pipeline_phase', onPhase);
      emitter.off('agent_update', onAgent);
      emitter.off('human_gate_required', onGate);
      emitter.off('quarantine_triggered', onQuarantine);
      emitter.off('self_healing_proposal', onProposal);
      emitter.off('log', onLog);
    };
  }

  /**
   * Starts reading NDJSON `HarnessCommand`s line-by-line from `input` until EOF or `close()`.
   */
  listen(onCommand: (cmd: HarnessCommand) => Promise<void> | void): Promise<void> {
    this.isolateStdout();

    const rl = readline.createInterface({
      input: this.input,
      crlfDelay: Infinity,
    });
    this.rl = rl;

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return;
      }
      const parsed = parseHarnessCommand(trimmed);
      if (!parsed.ok) {
        this.log('error', parsed.error, 'rpc_transport');
        return;
      }
      void Promise.resolve(onCommand(parsed.command)).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.log('error', `Command "${parsed.command.type}" failed: ${message}`, 'rpc_transport');
      });
    });

    const triggerShutdown = async (reason: 'eof' | 'sigint' | 'sigterm' | 'command') => {
      if (this.shutdownTriggered) {
        return;
      }
      this.shutdownTriggered = true;
      try {
        await this.onShutdown?.(reason);
      } catch {
        // Best-effort cleanup
      }
      this.close();
    };

    if (this.installSignalHandlers) {
      this.sigintHandler = () => {
        void triggerShutdown('sigint');
      };
      this.sigtermHandler = () => {
        void triggerShutdown('sigterm');
      };
      process.once('SIGINT', this.sigintHandler);
      process.once('SIGTERM', this.sigtermHandler);
    }

    return new Promise<void>((resolve) => {
      rl.once('close', () => {
        void triggerShutdown('eof').finally(() => {
          this.cleanup();
          resolve();
        });
      });
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.rl?.close();
    this.cleanup();
  }

  private cleanup(): void {
    if (this.sigintHandler) {
      process.removeListener('SIGINT', this.sigintHandler);
      this.sigintHandler = undefined;
    }
    if (this.sigtermHandler) {
      process.removeListener('SIGTERM', this.sigtermHandler);
      this.sigtermHandler = undefined;
    }
    this.restoreStdout();
  }
}
