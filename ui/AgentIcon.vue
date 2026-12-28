<script setup>
defineProps({ size: { type: Number, default: 18 } })
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
    <path d="M10 5.25C11.1 10.7 12.3 11.9 17.75 13C12.3 14.1 11.1 15.3 10 20.75C8.9 15.3 7.7 14.1 2.25 13C7.7 11.9 8.9 10.7 10 5.25Z" />
    <path d="M18.5 2.5V8.5M15.5 5.5H21.5" />
  </svg>
</template>
