import { ApiError } from "./errors";

export type LoginGuardConfig = {
  /** Échecs permis sur un même compte avant blocage. */
  maxFailuresPerAccount: number;
  /** Échecs permis depuis une même adresse IP, tous comptes confondus (D28). */
  maxFailuresPerIp: number;
  /** Fenêtre de comptage : un échec plus vieux que cela est oublié. */
  windowMs: number;
  /** Durée du blocage une fois le seuil atteint. */
  lockMs: number;
  /** Nombre maximal de clés suivies (borne la mémoire). */
  maxKeys?: number;
  /** Horloge injectable : les tests n'attendent pas 15 vraies minutes. */
  now?: () => number;
};

export const LOGIN_GUARD_DEFAULTS: LoginGuardConfig = {
  maxFailuresPerAccount: 5,
  maxFailuresPerIp: 20,
  windowMs: 15 * 60 * 1000,
  lockMs: 15 * 60 * 1000,
};

type Entry = { failures: number; firstFailureAt: number; lockedUntil: number };

type Counted = { failures: number; locked: boolean };
/** Un essai compté d'avance, sur le compte et sur l'IP. */
export type Attempt = {
  account: Counted;
  ip: Counted;
  maxAccount: number;
  maxIp: number;
};

/**
 * Compte les échecs d'une clé (un compte, une adresse IP) et la bloque quand
 * le seuil est atteint. Fenêtre fixe qui commence au premier échec : « 5 échecs
 * en 15 minutes ». Comme le limiteur du TP 1, l'état vit dans la mémoire de CE
 * processus (D10).
 */
export function createFailureCounter(options: {
  max: number;
  windowMs: number;
  lockMs: number;
  maxKeys: number;
  now: () => number;
}) {
  const { max, windowMs, lockMs, maxKeys, now } = options;
  const entries = new Map<string, Entry>();

  /** Secondes de blocage restantes, 0 si la clé n'est pas bloquée. */
  function lockedFor(key: string): number {
    const lockedUntil = entries.get(key)?.lockedUntil ?? 0;
    const remaining = lockedUntil - now();
    return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
  }

  /** Note un échec. Renvoie le nombre d'échecs dans la fenêtre, et si la clé vient d'être bloquée. */
  function fail(key: string): { failures: number; locked: boolean } {
    const t = now();
    const known = entries.get(key);
    // Fenêtre écoulée : le comptage repart, mais un blocage encore en cours est
    // conservé (sinon un échec tardif lèverait le blocage avant son terme).
    const entry: Entry =
      known && t - known.firstFailureAt < windowMs
        ? known
        : {
            failures: 0,
            firstFailureAt: t,
            lockedUntil: known?.lockedUntil ?? 0,
          };
    entry.failures += 1;
    const failures = entry.failures;
    const locked = failures >= max;
    if (locked) {
      // Le blocage repart de zéro : à sa fin, le compte a de nouveau `max` essais.
      entry.lockedUntil = t + lockMs;
      entry.failures = 0;
      entry.firstFailureAt = t;
    }
    // Réinsertion en fin de Map : la première clé est la plus anciennement touchée.
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maxKeys) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    return { failures, locked };
  }

  function reset(key: string) {
    entries.delete(key);
  }

  /** Rend l'essai compté d'avance par fail() quand il a finalement réussi. */
  function undo(key: string, lockedByIt: boolean) {
    const entry = entries.get(key);
    if (!entry) return;
    if (lockedByIt) {
      entry.lockedUntil = 0;
      entry.failures = max - 1;
    } else {
      entry.failures = Math.max(0, entry.failures - 1);
    }
  }

  return { lockedFor, fail, reset, undo, max };
}

export function createLoginGuard(partial: Partial<LoginGuardConfig> = {}) {
  const config = { ...LOGIN_GUARD_DEFAULTS, ...partial };
  const now = config.now ?? Date.now;
  const maxKeys = config.maxKeys ?? 100_000;
  const accounts = createFailureCounter({
    max: config.maxFailuresPerAccount,
    windowMs: config.windowMs,
    lockMs: config.lockMs,
    maxKeys,
    now,
  });
  const ips = createFailureCounter({
    max: config.maxFailuresPerIp,
    windowMs: config.windowMs,
    lockMs: config.lockMs,
    maxKeys,
    now,
  });

  return {
    /**
     * À appeler AVANT toute attente (requête SQL, Argon2) : 429 si le compte ou
     * l'IP est bloqué, sinon l'essai est compté tout de suite comme un échec.
     * Contrôler et compter dans le même tour de boucle empêche 500 requêtes
     * parallèles de passer toutes avant que le premier échec soit noté.
     */
    attempt(account: string, ip: string): Attempt {
      const seconds = Math.max(accounts.lockedFor(account), ips.lockedFor(ip));
      if (seconds > 0) throw loginLocked(seconds);
      return {
        account: accounts.fail(account),
        ip: ips.fail(ip),
        maxAccount: accounts.max,
        maxIp: ips.max,
      };
    },
    /**
     * L'essai a réussi : le compteur du compte repart à zéro. Celui de l'IP rend
     * seulement le point compté d'avance : le remettre à zéro laisserait un
     * attaquant intercaler une connexion à son propre compte toutes les
     * 19 tentatives pour ne jamais être bloqué.
     */
    success(account: string, ip: string, attempt: Attempt) {
      accounts.reset(account);
      ips.undo(ip, attempt.ip.locked);
    },
  };
}

export type LoginGuard = ReturnType<typeof createLoginGuard>;

const loginLocked = (seconds: number) =>
  new ApiError(
    429,
    "LOGIN_LOCKED",
    `Trop d'échecs de connexion. Réessayez dans ${seconds} seconde${seconds > 1 ? "s" : ""}.`,
    [],
    { "Retry-After": String(seconds) },
  );
