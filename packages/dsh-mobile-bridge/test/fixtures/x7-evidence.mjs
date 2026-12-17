export function assessTaskIsolation(evidence) {
    const state = (s) => ({ state: s, enforceableActions: [] });
    if (evidence.mechanism === 'absent')
        return state('unsupported');
    if (evidence.mechanism !== 'present')
        return state('unknown');
    if (evidence.environment === 'restricted')
        return state('environment-restricted');
    if (evidence.environment !== 'permitted')
        return state('unknown');
    if (evidence.adapter === 'none')
        return state('not-implemented');
    if (evidence.adapter !== 'attempted' || evidence.established === undefined)
        return state('unknown');
    if (evidence.established && evidence.revalidated === undefined)
        return state('unknown');
    if (evidence.established !== true)
        return state('establishment-failed');
    return evidence.revalidated === true ? state('verified') : state('establishment-failed');
}
export function evaluateTaskIsolationBoundaryProof(proof) {
    const missing = [];
    if (proof.workspaceRead !== 'allowed')
        missing.push('workspaceRead');
    if (proof.workspaceWrite !== 'allowed')
        missing.push('workspaceWrite');
    if (proof.outsideRead !== 'denied')
        missing.push('outsideRead');
    if (proof.outsideWrite !== 'denied')
        missing.push('outsideWrite');
    if (proof.descendants !== 'confined')
        missing.push('descendants');
    if (proof.exit !== 'proved')
        missing.push('exit');
    return { state: missing.length === 0 ? 'verified' : 'incomplete', missing, enforceableActions: [] };
}
