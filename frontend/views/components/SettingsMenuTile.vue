<template lang='pug'>
button.is-unstyled.menu-tile(
  ref='tile'
  @click.stop='onTileClick'
  :class='["is-style-" + variant, { "is-expanded": ephemeral.expanded }]'
  :aria-disabled='isDisabled'
  :aria-expanded='ephemeral.expanded'
)
  .tile-upper-section(:data-test='testId')
    .tile-text {{ menuName }}
    .tile-info-segment(v-if='$slots.info' @click.stop='')
      slot(name='info')
    i(v-if='!noIcon' :class='iconClasses')

  .tile-lower-section(
    v-if='isExpandable'
    :aria-hidden='!ephemeral.expanded'
  )
    slot(name='lower')
</template>

<script setup lang='ts'>
import { computed, reactive, useTemplateRef } from 'vue'
import type { PropType } from 'vue'

type Variant = 'default' | 'outlined' | 'danger' | 'disabled'

const props = defineProps({
  variant: {
    type: String as PropType<Variant>,
    default: 'default',
    validator: (v: string) => ['default', 'outlined', 'danger', 'disabled'].includes(v)
  },
  isExpandable: {
    type: Boolean,
    default: false
  },
  testId: {
    type: String,
    default: ''
  },
  menuName: {
    type: String,
    default: ''
  },
  icon: {
    type: String,
    default: ''
  },
  noIcon: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['click', 'expand', 'fold'])

const tile = useTemplateRef<HTMLButtonElement>('tile')

const ephemeral = reactive({
  expanded: false
})

const iconClasses = computed(() => [
  props.isExpandable
    ? 'icon-chevron-down'
    : props.icon ? `icon-${props.icon}` : 'icon-chevron-right',
  'tile-icon'
])

const isDisabled = computed(() => props.variant === 'disabled')

function onTileClick (e: MouseEvent) {
  if (isDisabled.value) { return }

  const isLowerSectionClicked = (e.target as HTMLElement).closest('.tile-lower-section')

  if (!isLowerSectionClicked) {
    toggleExpanded()
    emit('click')
  }
}

function toggleExpanded () {
  if (props.isExpandable && !isDisabled.value) {
    const valToSet = !ephemeral.expanded
    const evtName = valToSet ? 'expand' : 'fold'

    emit(evtName)
    ephemeral.expanded = valToSet

    if (valToSet) {
      // If expanded, scroll to the tile to make the content visible
      setTimeout(() => {
        tile.value?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }, 300)
    }
  }
}

// Parent components can only access what's exposed here. `UserSettingsTabMenuItem.vue` calls it through a ref.
defineExpose({ toggleExpanded })
</script>
