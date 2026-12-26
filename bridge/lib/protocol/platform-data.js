/** Snapshot hostile input exactly once through own data descriptors. No property Get or JSON hooks. */
export function platformDataSnapshot(value) {
    const active = new Set();
    let budget = 0;
    function copy(v, depth) {
        if (++budget > 262_144 || depth > 32)
            throw new TypeError('Invalid platform data budget');
        if (v === null || typeof v === 'boolean' || typeof v === 'string')
            return v;
        if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0))
            return v;
        if (!v || typeof v !== 'object' || active.has(v))
            throw new TypeError('Invalid platform data');
        const proto = Object.getPrototypeOf(v), keys = Reflect.ownKeys(v);
        active.add(v);
        let result;
        if (Array.isArray(v)) {
            const length = Object.getOwnPropertyDescriptor(v, 'length');
            if (proto !== Array.prototype || !length || !Object.hasOwn(length, 'value') || !Number.isSafeInteger(length.value)
                || length.value < 0 || length.value > 10_000 || keys.length !== length.value + 1)
                throw new TypeError('Invalid platform array');
            const items = [];
            for (let i = 0; i < length.value; i++) {
                const d = Object.getOwnPropertyDescriptor(v, String(i));
                if (!d || !Object.hasOwn(d, 'value') || !d.enumerable)
                    throw new TypeError('Invalid platform array member');
                items.push(copy(d.value, depth + 1));
            }
            result = items;
        }
        else {
            if (proto !== Object.prototype && proto !== null)
                throw new TypeError('Invalid platform record');
            const data = {};
            for (const key of keys) {
                if (typeof key !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(key) || ['constructor', 'prototype'].includes(key))
                    throw new TypeError('Invalid platform member');
                const d = Object.getOwnPropertyDescriptor(v, key);
                if (!d || !Object.hasOwn(d, 'value') || !d.enumerable)
                    throw new TypeError('Invalid platform descriptor');
                data[key] = copy(d.value, depth + 1);
            }
            result = data;
        }
        active.delete(v);
        return result;
    }
    return copy(value, 0);
}
/** Validation and result refer to the very same fresh snapshot. */
export function platformParseData(value, check) {
    try {
        const snapshot = platformDataSnapshot(value);
        return check(snapshot) ? snapshot : null;
    }
    catch {
        return null;
    }
}
