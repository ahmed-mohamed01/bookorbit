<script setup lang="ts">
import PaginationNav from '@/components/PaginationNav.vue'

defineProps<{ page: number; pageCount: number }>()
const emit = defineEmits<{ page: [value: number] }>()

function handlePage(value: number) {
  emit('page', value)
}
</script>

<template>
  <PaginationNav :page="page" :total-pages="pageCount" @update:page="handlePage" />
</template>
