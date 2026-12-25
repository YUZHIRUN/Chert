<script setup>
defineProps({ size: { type: Number, default: 18 } })
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
    <path d="M10 4.5C11.3 10.7 12.3 11.7 18.5 13C12.3 14.3 11.3 15.3 10 21.5C8.7 15.3 7.7 14.3 1.5 13C7.7 11.7 8.7 10.7 10 4.5Z" />
    <path d="M18.5 1.5Q19 5 22.5 5.5Q19 6 18.5 9.5Q18 6 14.5 5.5Q18 5 18.5 1.5Z" fill="currentColor" stroke-width=".8" />
  </svg>
</template>
