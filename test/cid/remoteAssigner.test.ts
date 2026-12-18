import type {UserRouteConfig} from 'fetch-mock';
import fetchMock from 'fetch-mock';
import {RemoteAssigner} from '../../src/cid';
import {CLIENT_LIBRARY} from '../../src/constants';

jest.mock(
    '../../src/constants',
    () => ({
        ...jest.requireActual('../../src/constants'),
        'X-Client-Library': 'Plug v1.0.0',
    }),
);

describe('A remote CID assigner', () => {
    const ENDPOINT = 'https://localhost:8080/endpoint';

    const requestMatcher: UserRouteConfig = {
        method: 'GET',
        headers: {
            'X-Client-Library': CLIENT_LIBRARY,
        },
        url: ENDPOINT,
        response: '123',
    };

    beforeEach(() => {
        fetchMock.removeRoutes();
        fetchMock.clearHistory();
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        fetchMock.unmockGlobal();
    });

    it('should call a HTTP endpoint to assign a CID', async () => {
        const cachedAssigner = new RemoteAssigner(ENDPOINT);

        fetchMock.mockGlobal().route(requestMatcher);

        await expect(cachedAssigner.assignCid()).resolves.toEqual('123');
    });

    it('should fail if a HTTP error occurs', async () => {
        const cachedAssigner = new RemoteAssigner(ENDPOINT);

        fetchMock.mockGlobal().route({
            ...requestMatcher,
            response: 503,
        });

        await expect(cachedAssigner.assignCid()).rejects.toThrow('Failed to assign CID: service Unavailable');
    });

    it('should abort a stalled assignment and allow a fresh request after timeout', async () => {
        jest.useFakeTimers();

        const request = jest.spyOn(globalThis, 'fetch')
            .mockImplementationOnce(() => new Promise(() => {}))
            .mockResolvedValueOnce(new Response('123'));

        const assigner = new RemoteAssigner(ENDPOINT);
        const pending = assigner.assignCid();

        expect(assigner.assignCid()).toBe(pending);

        jest.advanceTimersByTime(10_000);

        await expect(pending).rejects.toHaveProperty('name', 'TimeoutError');

        expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);

        await expect(assigner.assignCid()).resolves.toBe('123');

        expect(request).toHaveBeenCalledTimes(2);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('should not assign CIDs concurrently', async () => {
        const cachedAssigner = new RemoteAssigner(ENDPOINT);

        let resolve: {(value: string): void} = jest.fn();

        fetchMock.mockGlobal().route({
            ...requestMatcher,
            response: new Promise(resolver => {
                resolve = resolver;
            }),
        });

        const done = jest.fn();

        const firstCid = cachedAssigner.assignCid();
        const secondCid = cachedAssigner.assignCid();

        firstCid.then(done);
        secondCid.then(done);

        expect(done).not.toHaveBeenCalled();

        resolve('123');

        await expect(firstCid).resolves.toEqual('123');
        await expect(secondCid).resolves.toEqual('123');

        expect(done).toHaveBeenCalled();
    });

    it('should pass the current CID to the endpoint', async () => {
        const cachedAssigner = new RemoteAssigner(ENDPOINT);

        fetchMock.mockGlobal().route({
            ...requestMatcher,
            url: `${ENDPOINT}?cid=321`,
        });

        await expect(cachedAssigner.assignCid('321')).resolves.toEqual('123');
    });
});
