import { describe, expect, it } from 'vitest';
import {
  billAmountOrClause,
  buildEquipmentFilterExpression,
  buildLocationFilterExpression,
  clampNearRadiusKm,
  customerServiceTypeOrClause,
  formatNearbyDistanceLabel,
  formatNearRadiusLabel,
  jobServiceTypeOrClause,
  parseNearRadiusKm,
} from './advancedCustomerSearch';

describe('parseNearRadiusKm', () => {
  it('treats bare numbers as kilometres', () => {
    expect(parseNearRadiusKm('2')).toBe(2);
    expect(parseNearRadiusKm('0.05')).toBe(0.05);
  });

  it('parses metres including 50m', () => {
    expect(parseNearRadiusKm('50m')).toBe(0.05);
    expect(parseNearRadiusKm('50 m')).toBe(0.05);
    expect(parseNearRadiusKm('200 metres')).toBe(0.2);
    expect(parseNearRadiusKm('1km')).toBe(1);
  });

  it('does not treat maps as metres', () => {
    expect(parseNearRadiusKm('maps')).toBeNull();
    expect(parseNearRadiusKm('')).toBeNull();
  });
});

describe('formatNearRadiusLabel', () => {
  it('shows metres under 1 km', () => {
    expect(formatNearRadiusLabel(0.05)).toBe('50 m');
    expect(formatNearRadiusLabel(0.2)).toBe('200 m');
    expect(formatNearRadiusLabel(2)).toBe('2 km');
  });
});

describe('formatNearbyDistanceLabel', () => {
  it('uses metres below 1 km and km at or above', () => {
    expect(formatNearbyDistanceLabel(0)).toBe('0 m');
    expect(formatNearbyDistanceLabel(0.08)).toBe('80 m');
    expect(formatNearbyDistanceLabel(2)).toBe('2 km');
  });
});

describe('clampNearRadiusKm', () => {
  it('keeps 50 m and caps at 50 km', () => {
    expect(clampNearRadiusKm(0.05)).toBe(0.05);
    expect(clampNearRadiusKm(80)).toBe(50);
  });

  it('falls back to 100 m', () => {
    expect(clampNearRadiusKm(Number.NaN)).toBe(0.1);
  });
});

describe('buildLocationFilterExpression', () => {
  it('requires both words of a society name', () => {
    const expr = buildLocationFilterExpression('Rohan Upavan');
    expect(expr?.startsWith('and(')).toBe(true);
    expect(expr).toContain('%rohan%');
    expect(expr).toContain('%upavan%');
  });

  it('keeps comma-separated areas as alternatives', () => {
    const expr = buildLocationFilterExpression('Kasavanahalli, Haralur');
    expect(expr?.startsWith('or(')).toBe(true);
  });

  it('lets approximate search match any word', () => {
    const expr = buildLocationFilterExpression('Rohan Upavan', 'any');
    expect(expr?.includes('and(')).toBe(false);
    expect(expr).toContain('%rohan%');
    expect(expr).toContain('%upavan%');
  });
});

describe('buildEquipmentFilterExpression', () => {
  it('requires every word of a brand-model label, on brand or model', () => {
    const expr = buildEquipmentFilterExpression(
      'Hydrogen RO - AquaSmart',
      ['brand', 'model'],
      'all'
    );
    expect(expr?.startsWith('or(and(')).toBe(true);
    expect(expr).toContain('brand.ilike.%hydrogen%');
    expect(expr).toContain('model.ilike.%hydrogen%');
    expect(expr).toContain('brand.ilike.%aquasmart%');
    expect(expr).toContain('model.ilike.%aquasmart%');
    expect(expr).toContain('model.ilike.%aqua%smart%');
  });

  it('lets approximate search match any word, including Aqua Smart', () => {
    const expr = buildEquipmentFilterExpression(
      'Hydrogen RO - AquaSmart',
      ['model'],
      'any'
    );
    expect(expr?.includes('and(')).toBe(false);
    expect(expr).toContain('model.ilike.%aquasmart%');
    expect(expr).toContain('model.ilike.%aqua%smart%');
  });
});

describe('service type and bill clauses', () => {
  it('matches Softener including RO_SOFTENER', () => {
    expect(jobServiceTypeOrClause('SOFTENER')).toContain('SOFTENER');
    expect(jobServiceTypeOrClause('SOFTENER')).toContain('%SOFT%');
    expect(customerServiceTypeOrClause('SOFTENER')).toBe(jobServiceTypeOrClause('SOFTENER'));
  });

  it('ORs payment_amount and actual_cost', () => {
    expect(billAmountOrClause(30000, 40000)).toBe(
      'and(payment_amount.gte.30000,payment_amount.lte.40000),and(actual_cost.gte.30000,actual_cost.lte.40000)'
    );
  });
});
