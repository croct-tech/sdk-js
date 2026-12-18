import type {Logger} from '../logging';
import {NullLogger} from '../logging';
import {formatCause} from '../error';
import type {CidAssigner} from './assigner';
import {CLIENT_LIBRARY} from '../constants';

export class CidAssignmentError extends Error {
    public readonly status: number;

    public constructor(response: Response) {
        super(`Failed to assign CID: ${formatCause(response.statusText)}`);

        this.status = response.status;
    }
}

export class RemoteAssigner implements CidAssigner {
    private readonly logger: Logger;

    private readonly endpoint: string;

    private pending?: Promise<string>;

    public constructor(endpoint: string, logger?: Logger) {
        this.endpoint = endpoint;
        this.logger = logger ?? new NullLogger();
    }

    public assignCid(currentCid?: string): Promise<string> {
        if (this.pending === undefined) {
            const controller = new AbortController();
            let timer: number;

            const timeout = new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () => {
                        reject(new DOMException('Client ID assignment timed out.', 'TimeoutError'));
                        controller.abort();
                    },
                    10_000,
                );
            });

            this.pending = Promise.race([this.fetchCid(controller.signal, currentCid), timeout]).finally(() => {
                clearTimeout(timer);
                this.pending = undefined;
            });
        }

        return this.pending;
    }

    private async fetchCid(signal: AbortSignal, currentCid?: string): Promise<string> {
        const options: RequestInit = {
            method: 'GET',
            signal: signal,
            credentials: 'include',
            headers: {
                'X-Client-Library': CLIENT_LIBRARY,
            },
        };

        const endpoint = new URL(this.endpoint);

        if (currentCid !== undefined) {
            endpoint.searchParams.set('cid', currentCid);
        }

        const response = await fetch(endpoint, options);

        if (!response.ok) {
            const error = new CidAssignmentError(response);

            this.logger.error(error.message);

            throw error;
        }

        this.logger.debug('New CID successfully assigned');

        return response.text();
    }
}
