// Extrae la ficha estructurada de `/data/wow/item/<id>` sin depender de Node.
// Es el mismo `extractTooltip` que usaba el servidor original, con nombres
// estrictos: si un texto no viene en el locale pedido se deja vacío; nunca se
// copia el inglés ni otro idioma.

export function localizedName(value, locale) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return value[locale] || '';
}

export function extractTooltip(data, locale) {
  const preview = data?.preview_item;
  if (!preview) return null;

  const text = (value) => localizedName(value, locale) || '';
  const display = (value) => text(value?.display_string);
  const sellStrings = preview.sell_price?.display_strings;

  return {
    name: text(preview.name) || text(data.name),
    quality: preview.quality?.type || data.quality?.type || 'COMMON',
    qualityName: text(preview.quality?.name),
    binding: text(preview.binding?.name),
    bindingType: preview.binding?.type || null,
    isBoundOnPickup: ['ON_ACQUIRE', 'BIND_ON_PICKUP'].includes(preview.binding?.type),
    unique: text(preview.unique) || text(preview.unique_equipped),
    limitCategory: text(preview.limit_category),
    itemLevel: preview.level?.value ?? data.level ?? null,
    itemLevelText: display(preview.level),
    subclassName: text(preview.item_subclass?.name),
    inventoryName: text(preview.inventory_type?.name),
    armor: display(preview.armor?.display),
    weapon: preview.weapon ? {
      damage: display(preview.weapon.damage),
      speed: display(preview.weapon.attack_speed),
      dps: display(preview.weapon.dps),
    } : null,
    stats: (preview.stats || []).map((stat) => ({
      type: stat.type?.type || '',
      text: display(stat.display),
      bonus: Boolean(stat.is_equip_bonus),
      muted: Boolean(stat.is_negated),
    })).filter((stat) => stat.text),
    spells: (preview.spells || []).map((spell) => ({
      name: text(spell.spell?.name),
      description: text(spell.description),
    })).filter((spell) => spell.description),
    charges: display(preview.charges),
    conjured: text(preview.conjured),
    requirements: display(preview.requirements?.level),
    durability: display(preview.durability),
    itemSet: text(preview.item_set?.name),
    sellPrice: sellStrings ? {
      header: text(sellStrings.header),
      gold: text(sellStrings.gold),
      silver: text(sellStrings.silver),
      copper: text(sellStrings.copper),
    } : null,
    description: text(preview.description),
  };
}
