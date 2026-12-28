import type {ChannelListener, DuplexChannel} from './channel';
import {MessageDeliveryError} from './channel';
import type {Envelope} from './guaranteedChannel';
import type {Logger} from '../logging';
import {NullLogger} from '../logging';
import type {CidAssigner} from '../cid';
import {CidAssignmentError} from '../cid/remoteAssigner';
import {formatMessage} from '../error';
import {Help} from '../help';
import type {EventPublisher, PublishRequest} from '../eventPublisher';
import {PublishError, PublishErrorType} from '../eventPublisher';

const BLOCKED_MESSAGE = 'Tracking appears to be blocked.';

export type Configuration = {
    publisher: EventPublisher,
    cidAssigner: CidAssigner,
    logger?: Logger,
};

/**
 * @deprecated Use `PublishErrorType` from the `eventPublisher` module instead.
 */
export enum TrackingErrorType {
    SUSPENDED_SERVICE = 'https://croct.help/sdk/javascript/suspended-service',
    // Server errors
    INTERNAL_ERROR = 'https://croct.help/api/event-tracking/internal-error',
}

export class HttpBeaconChannel implements DuplexChannel<string, Envelope<string, string>> {
    private readonly configuration: Omit<Configuration, 'logger'>;

    private readonly logger: Logger;

    private readonly listeners: Array<ChannelListener<string>> = [];

    private closed = false;

    private failures = 0;

    private blockedUntil = 0;

    public constructor({logger = new NullLogger(), ...configuration}: Configuration) {
        this.configuration = configuration;
        this.logger = logger;
    }

    public async publish({id: receiptId, message}: Envelope<string, string>): Promise<void> {
        if (this.closed) {
            return Promise.reject(MessageDeliveryError.nonRetryable('Channel is closed'));
        }

        if (Date.now() < this.blockedUntil) {
            throw MessageDeliveryError.nonRetryable(BLOCKED_MESSAGE);
        }

        const {token, timestamp, context, payload: {type, ...payload}} = JSON.parse(message);
        const {publisher, cidAssigner} = this.configuration;

        try {
            const request: PublishRequest = {
                type: type,
                payload: payload,
                clientId: await cidAssigner.assignCid(),
                timestamp: timestamp,
                context: context,
                userToken: token,
            };

            await publisher.publish(request, {extra: {keepalive: true}});
        } catch (error) {
            this.logger.error(`Failed to publish beacon: ${formatMessage(error)}`);

            // Browsers report blocked requests as generic network failures.
            const unreachable = error instanceof PublishError
                ? error.networkError || error.response.type === PublishErrorType.TIMEOUT
                : error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError');

            this.failures = unreachable && navigator.onLine !== false ? this.failures + 1 : 0;

            if (this.failures >= 3) {
                this.blockedUntil = Date.now() + 60_000;
                this.failures = 0;

                throw MessageDeliveryError.nonRetryable(BLOCKED_MESSAGE);
            }

            if (error instanceof CidAssignmentError && !HttpBeaconChannel.isRetryable(error.status)) {
                throw MessageDeliveryError.nonRetryable(error);
            }

            if (error instanceof PublishError && !HttpBeaconChannel.isRetryable(error.response.status)) {
                // The publisher already logs the help for known problems
                if (Help.forApiProblem(error.response) === undefined) {
                    this.logger.error(`Beacon rejected with non-retryable status: ${error.response.title}`);
                }

                throw MessageDeliveryError.nonRetryable(error.response.title);
            }

            throw error instanceof MessageDeliveryError ? error : MessageDeliveryError.retryable(error);
        }

        this.failures = 0;
        this.notify(receiptId);
    }

    public subscribe(listener: ChannelListener<string>): void {
        if (!this.listeners.includes(listener)) {
            this.listeners.push(listener);
        }
    }

    public unsubscribe(listener: ChannelListener<string>): void {
        const index = this.listeners.indexOf(listener);

        if (index >= 0) {
            this.listeners.splice(index, 1);
        }
    }

    private notify(receiptId: string): void {
        this.listeners.forEach(dispatch => dispatch(receiptId));
    }

    public close(): Promise<void> {
        this.closed = true;

        return Promise.resolve();
    }

    private static isRetryable(status: number): boolean {
        // Retry on any server error and client errors 429 (rate limit) and 408 (request timeout)
        return status >= 500 || status === 429 || status === 408;
    }
}
