// Hachage des mots de passe (bloc 2, étape 1, voir DECISIONS.md D15).
// Argon2id, fourni par Bun : aucune dépendance à ajouter.

// Paramètres minimaux recommandés par l'OWASP pour Argon2id : 19 Mio de mémoire,
// 2 passes. Environ 12 ms par hachage sur la machine de développement : invisible
// pour un utilisateur, mais un attaquant qui a volé la base paie ce coût (et ces
// 19 Mio) pour CHAQUE mot de passe essayé.
const ARGON2ID = {
  algorithm: "argon2id",
  memoryCost: 19456,
  timeCost: 2,
} as const;

export const hashPassword = (password: string) =>
  Bun.password.hash(password, ARGON2ID);

/** Le sel et les paramètres sont lus dans le hash lui-même. */
export const verifyPassword = (password: string, hash: string) =>
  Bun.password.verify(password, hash);
