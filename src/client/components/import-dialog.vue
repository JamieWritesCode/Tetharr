<script setup lang="ts">
/**
 * The bulk import dialog for one Arr connection. Scans the connection for unmanaged local files, lists what will be
 * adopted and pinned (along with any mixed Sonarr seasons skipped to avoid unexpected copying), and runs the import
 * once the user confirms.
 */

import { PhInfo, PhTrayArrowDown, PhWarning, PhWarningCircle, PhX } from "@phosphor-icons/vue";
import { size } from "../format.ts";
import * as ArrsService from "../services/arrs.ts";

const props = defineProps<{ arr: { id: number; name: string; type: "radarr" | "sonarr" } }>();
const emit = defineEmits<{ done: [] }>();

const { data, isPending, error } = ArrsService.usePreview(() => props.arr.id);
const { mutate: adopt, isPending: adopting, error: adoptError } = ArrsService.useAdopt();

// How a Sonarr item's scope is labelled in the preview list
const scope = (season: number | null) =>
  season === null ? "Whole series" : season === 0 ? "Specials" : `Season ${season}`;
</script>

<template>
  <div>
    <header class="mb-5 flex items-start justify-between gap-4">
      <div>
        <h2 class="text-lg font-semibold">Import from {{ arr.name }}</h2>
        <p v-if="data?.files" class="mt-0.5 font-mono text-xs text-base-content/60">
          {{ data.items.length }} {{ data.items.length === 1 ? "title" : "titles" }} · {{ data.files }}
          {{ data.files === 1 ? "file" : "files" }} · {{ size(data.bytes) }}
        </p>
      </div>
      <button type="button" class="btn btn-square btn-ghost btn-sm" aria-label="Close" @click="emit('done')">
        <PhX class="size-4" />
      </button>
    </header>

    <div v-if="isPending" class="flex items-center gap-3 py-8 text-sm text-base-content/70">
      <span class="loading loading-sm loading-spinner" />
      Scanning {{ arr.name }} for unmanaged local files…
    </div>

    <div v-else-if="error" role="alert" class="alert alert-soft alert-error">
      <PhWarningCircle class="size-5 shrink-0" />{{ error.message }}
    </div>

    <template v-else-if="data">
      <p v-if="!data.files && !data.skipped.length" class="py-4 text-sm text-base-content/70">
        No unmanaged local files found in {{ arr.name }}.
      </p>

      <div v-else class="flex flex-col gap-5">
        <ul
          v-if="data.items.length"
          class="max-h-56 divide-y divide-base-300 overflow-y-auto rounded-box border border-base-300"
        >
          <li
            v-for="item in data.items"
            :key="`${item.media}-${item.season ?? 'all'}`"
            class="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
          >
            <div class="flex min-w-0 items-center gap-2">
              <span class="truncate font-medium">{{ item.title }}</span>
              <span v-if="arr.type === 'sonarr'" class="badge shrink-0 badge-ghost badge-sm">
                {{ scope(item.season) }}
              </span>
            </div>
            <span class="shrink-0 font-mono text-xs text-base-content/60">
              <template v-if="arr.type === 'sonarr'">
                {{ item.files }} {{ item.files === 1 ? "file" : "files" }} ·
              </template>
              {{ size(item.bytes) }}
            </span>
          </li>
        </ul>
        <p v-else class="text-sm text-base-content/70">No whole titles or seasons are ready for bulk import.</p>

        <!-- Mixed Sonarr seasons skipped so bulk import never starts copying streamed episodes -->
        <section v-if="data.skipped.length" class="rounded-box border border-warning/30 bg-warning/5 p-3.5">
          <p class="text-sm font-medium">
            {{ data.skipped.length }} mixed {{ data.skipped.length === 1 ? "season" : "seasons" }} skipped
          </p>
          <p class="mt-0.5 text-xs text-base-content/70">
            These seasons hold both local and streamed files. Import them from their series page if you want to pin the
            whole season.
          </p>
          <ul class="mt-2 flex max-h-32 flex-col gap-1 overflow-y-auto">
            <li
              v-for="item in data.skipped"
              :key="`${item.media}-${item.season}`"
              class="flex items-center justify-between gap-2 text-xs"
            >
              <RouterLink
                :to="`/series/${arr.id}/${item.media}#season-${item.season}`"
                class="min-w-0 link truncate link-hover"
                @click="emit('done')"
              >
                {{ item.title }} · {{ scope(item.season) }}
              </RouterLink>
              <span class="shrink-0 font-mono text-base-content/60">
                {{ item.unmanaged }} local, {{ item.streamed }} streamed
              </span>
            </li>
          </ul>
        </section>

        <section v-if="data.files">
          <h3 class="text-xs font-semibold tracking-wide text-base-content/50 uppercase">What this means</h3>
          <ul class="mt-2 flex flex-col gap-2">
            <li class="flex gap-3 text-sm">
              <PhInfo class="size-5 shrink-0 text-info" />
              Files stay where they are and their titles are pinned. Nothing is copied or moved.
            </li>
            <li class="flex gap-3 text-sm">
              <PhWarning class="size-5 shrink-0 text-warning" />
              Imported files have no original link. Unpinning one later deletes the local file and asks
              {{ arr.name }} to download it again.
            </li>
          </ul>
        </section>

        <div v-if="adoptError" role="alert" class="alert alert-soft alert-error">
          <PhWarningCircle class="size-5 shrink-0" />{{ adoptError.message }}
        </div>
      </div>
    </template>

    <footer class="mt-6 flex justify-end gap-2">
      <button type="button" class="btn btn-ghost" @click="emit('done')">
        {{ data?.files ? "Cancel" : "Close" }}
      </button>
      <button
        v-if="data?.files"
        type="button"
        class="btn btn-primary"
        :disabled="adopting"
        @click="adopt(arr.id, { onSuccess: () => emit('done') })"
      >
        <span v-if="adopting" class="loading loading-sm loading-spinner" />
        <PhTrayArrowDown v-else weight="bold" class="size-4" />
        Import {{ data.files }} {{ data.files === 1 ? "file" : "files" }}
      </button>
    </footer>
  </div>
</template>
