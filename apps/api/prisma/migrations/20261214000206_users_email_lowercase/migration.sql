-- Écrite à la main : Prisma ne modélise pas les contraintes CHECK (db:drift les ignore).
-- L'index UNIQUE sur email est sensible à la casse : l'unicité « une adresse, un
-- compte » ne tient que si toute adresse est stockée en minuscules. La base l'exige
-- au lieu de compter sur chaque appelant (route, seed, script).
ALTER TABLE "users" ADD CONSTRAINT "users_email_lowercase" CHECK ("email" = lower("email"));
