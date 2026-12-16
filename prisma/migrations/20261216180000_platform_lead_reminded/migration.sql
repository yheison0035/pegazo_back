-- Re-enganche por inactividad: marca cuándo el bot preguntó si sigue interesado.
ALTER TABLE "PlatformLead" ADD COLUMN "remindedAt" TIMESTAMP(3);
