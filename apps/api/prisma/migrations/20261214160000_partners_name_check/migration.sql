-- Écrite à la main (revue de la PR #25, D39) : Prisma ne modélise pas les CHECK.
-- `btrim` ne retire que l'espace : un nom fait de tabulations ou de sauts de ligne
-- passait `partners_name_not_blank`. La migration `partners` est déjà appliquée à
-- la base de développement (somme de contrôle) : on remplace la contrainte ici.
-- Un nom doit contenir au moins un caractère visible et faire 100 caractères au plus.
ALTER TABLE "partners" DROP CONSTRAINT "partners_name_not_blank";
ALTER TABLE "partners" ADD CONSTRAINT "partners_name_not_blank" CHECK ("name" ~ '\S' AND char_length("name") <= 100);
