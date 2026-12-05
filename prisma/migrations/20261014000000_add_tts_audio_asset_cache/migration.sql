-- Cache generated speech so repeat authoring requests reuse the same audio.
CREATE TABLE "TtsAudioAsset" (
    "id" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "voice" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en-gb',
    "modelRevision" TEXT NOT NULL,
    "cloudinaryPublicId" TEXT NOT NULL,
    "audioUrl" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TtsAudioAsset_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TtsAudioAsset_cloudinaryPublicId_key" ON "TtsAudioAsset"("cloudinaryPublicId");
CREATE UNIQUE INDEX "TtsAudioAsset_textHash_voice_language_modelRevision_key" ON "TtsAudioAsset"("textHash", "voice", "language", "modelRevision");
