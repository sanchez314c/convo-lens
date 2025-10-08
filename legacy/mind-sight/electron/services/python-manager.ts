/**
 * Python Process Manager
 *
 * Manages the lifecycle of the Python CUDA NLP microservice.
 * Handles spawning, monitoring, and restarting the Python process.
 */

import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import path from 'path';
import fs from 'fs';

/**
 * Python Manager Options
 */
export interface PythonManagerOptions {
  scriptPath: string;
  port?: number;
  autoStart?: boolean;
  restartOnCrash?: boolean;
  maxRestarts?: number;
}

/**
 * Python Process Manager
 *
 * Manages a Python FastAPI microservice for NLP processing.
 */
export class PythonManager extends EventEmitter {
  private process: ChildProcess | null = null;
  private scriptPath: string;
  private port: number;
  private autoStart: boolean;
  private restartOnCrash: boolean;
  private maxRestarts: number;
  private restartCount: number = 0;
  private _isRunning: boolean = false;

  constructor(options: PythonManagerOptions) {
    super();
    this.scriptPath = options.scriptPath;
    this.port = options.port || 61188;
    this.autoStart = options.autoStart ?? true;
    this.restartOnCrash = options.restartOnCrash ?? true;
    this.maxRestarts = options.maxRestarts || 3;

    // Auto-start if enabled
    if (this.autoStart) {
      this.start().catch((error) => {
        console.error('[MindSight] Python auto-start failed:', error);
      });
    }
  }

  /**
   * Start the Python process.
   *
   * The returned Promise resolves when the process signals readiness via stdout,
   * and rejects on process error, premature exit, or 30-second timeout.
   * Restart logic is handled after the original Promise settles to avoid
   * double-settle races.
   */
  async start(): Promise<void> {
    if (this._isRunning) {
      console.log('[MindSight] Python process already running');
      return;
    }

    if (!fs.existsSync(this.scriptPath)) {
      throw new Error(`Python script not found: ${this.scriptPath}`);
    }

    console.log(`[MindSight] Starting Python process: ${this.scriptPath}`);

    return new Promise<void>((resolve, reject) => {
      let settled = false;

      const settle = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };

      this.process = spawn('python3', [this.scriptPath], {
        cwd: path.dirname(this.scriptPath),
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          MINDSIGHT_PORT: this.port.toString(),
        },
      });

      // Handle stdout — detect readiness signal
      this.process.stdout?.on('data', (data) => {
        const output = data.toString().trim();
        console.log(`[Python] ${output}`);

        if (output.includes('Uvicorn running') || output.includes('Application startup complete')) {
          this._isRunning = true;
          this.restartCount = 0;
          this.emit('started', this.port);
          settle();
        }

        if (output.startsWith('PROGRESS:')) {
          try {
            const progressData = JSON.parse(output.substring(9));
            this.emit('progress', progressData);
          } catch (_e) {
            // ignore malformed progress lines
          }
        }
      });

      // Stderr is informational — log only
      this.process.stderr?.on('data', (data) => {
        console.error(`[Python Error] ${data.toString().trim()}`);
      });

      // Exit before readiness signal = failure
      this.process.on('exit', (code, signal) => {
        console.log(`[MindSight] Python process exited (code: ${code}, signal: ${signal})`);
        this._isRunning = false;
        this.emit('stopped');

        // Reject the current start() Promise if it hasn't settled yet
        settle(new Error(`Python process exited prematurely (code: ${code})`));

        // Schedule restart independently — does not affect original Promise
        if (this.restartOnCrash && code !== 0 && this.restartCount < this.maxRestarts) {
          this.restartCount++;
          console.log(
            `[MindSight] Restarting Python process (attempt ${this.restartCount}/${this.maxRestarts})`
          );
          setTimeout(() => {
            this.start().catch((error) => {
              this.emit('error', error);
            });
          }, 2000);
        } else if (this.restartCount >= this.maxRestarts) {
          const error = new Error('Max restart attempts reached');
          this.emit('error', error);
        }
      });

      // Spawn error (e.g. python3 not found)
      this.process.on('error', (error) => {
        console.error('[MindSight] Python process error:', error);
        this.emit('error', error);
        settle(error);
      });

      // 30-second startup timeout
      setTimeout(() => {
        settle(new Error('Python process startup timeout (30s)'));
      }, 30000);
    });
  }

  /**
   * Stop the Python process
   */
  async stop(): Promise<void> {
    if (!this.process || !this._isRunning) {
      return;
    }

    console.log('[MindSight] Stopping Python process...');

    return new Promise((resolve) => {
      if (this.process) {
        // Try graceful shutdown first
        this.process.kill('SIGTERM');

        // Force kill after 5 seconds
        setTimeout(() => {
          if (this.process) {
            this.process.kill('SIGKILL');
          }
          resolve();
        }, 5000);

        // Resolve on exit
        this.process.once('exit', () => resolve());
      } else {
        resolve();
      }
    });
  }

  /**
   * Restart the Python process
   */
  async restart(): Promise<void> {
    await this.stop();
    // Small delay before restart
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await this.start();
  }

  /**
   * Get the current status
   */
  getStatus(): string {
    if (!this.process) {
      return 'not_initialized';
    }
    if (this._isRunning) {
      return 'running';
    }
    return 'stopped';
  }

  /**
   * Check if the process is running
   * Alias kept as isRunningCheck() for backward compat; isRunning() satisfies the interface.
   */
  isRunning(): boolean {
    return this._isRunning;
  }

  /** @deprecated Use isRunning() */
  isRunningCheck(): boolean {
    return this._isRunning;
  }

  /**
   * Get the configured port
   */
  getPort(): number | null {
    return this._isRunning ? this.port : null;
  }
}
