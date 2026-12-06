import { query } from "./pool.js";


const DB_PROBE_TIMEOUT_MS = 2000;

const withTimeout = async <T>(
    promise: Promise<T>,
    ms: number,
): Promise <T | undefined> => {
    let timer: NodeJs.Timeout | undefined;

    const timeout = new Promise<undefined> ((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
        timer.unref();
    });

    try {
        return await Promise.race([promise, timeout]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
};


export checkDatabase = async (): Promise<boolean> => {
    try {
        const result = await withTimeOut(query("SELECT 1"), DB_PROBE_TIMEOUT_MS);
        return result !== undefined;
    } catch {
        return false;
    }
};
