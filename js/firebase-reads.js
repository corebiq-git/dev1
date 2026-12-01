import { auth, db } from './firebase-config.js';
import { collection, getDocs, query, where, orderBy } from 'https://www.gstatic.com/firebasejs/10.8.1/firebase-firestore.js';

// Coalesce concurrent identical reads only; never cache completed snapshots.
const pending = new Map();
export function sharedRead(key, loader) {
    const uid = auth.currentUser?.uid;
    const profile = window.currentUser;
    if (!uid || !profile) return Promise.resolve().then(loader);
    const scoped = JSON.stringify([uid, profile.role, profile.branch, key]);
    if (pending.has(scoped)) return pending.get(scoped);
    const request = Promise.resolve().then(loader);
    pending.set(scoped, request);
    const release = () => { if (pending.get(scoped) === request) pending.delete(scoped); };
    request.then(release, release);
    return request;
}
export function readBranches(ordered = false) {
    return sharedRead(ordered ? 'branches:name' : 'branches:unordered', () => getDocs(ordered
        ? query(collection(db, 'branches'), orderBy('name'))
        : collection(db, 'branches')));
}

export function readEmployees(kind, isAdmin, branch) {
    if (!['staff', 'therapists'].includes(kind)) throw new Error('Invalid employee collection');
    return sharedRead([kind, isAdmin, branch], () => getDocs(isAdmin
        ? collection(db, kind)
        : query(collection(db, kind), where('branch', '==', branch))));
}
