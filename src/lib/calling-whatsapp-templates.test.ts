import { describe, expect, it } from 'vitest';
import {
  callingColdTemplateFor,
  callingColdTemplateNeedsOpenWindow,
  callingServiceDueWhenLabel,
  suggestCallingFilterDue,
} from './calling-whatsapp-templates';

describe('calling filter due', () => {
  it('names the filter from how long ago the last visit was', () => {
    expect(suggestCallingFilterDue(40).due).toBe(false);
    expect(suggestCallingFilterDue(100)).toMatchObject({ due: true, badge: 'Prefilter due' });
    expect(suggestCallingFilterDue(200)).toMatchObject({ badge: 'Carbon due' });
    expect(suggestCallingFilterDue(400)).toMatchObject({ badge: 'Membrane due' });
  });

  it('uses the filter-due Meta template and keeps a service-due fallback phrase', () => {
    const cold = callingColdTemplateFor(
      'filter_due',
      'Anil',
      '',
      'hydrogenro',
      'prefilter replacement'
    );
    expect(cold.name).toBe('filter_due_notice_hro_v1');
    expect(cold.bodyParams).toEqual(['Anil', 'prefilter replacement']);
  });
});

describe('calling service due and missed call cold params', () => {
  it('uses last-service age for service-due {{2}}, never an upcoming visit', () => {
    expect(callingServiceDueWhenLabel(100)).toBe('3 months since last service');
    expect(callingServiceDueWhenLabel(null)).toBe('your RO service');
    const cold = callingColdTemplateFor('service_due', 'Anil', '', 'hydrogenro');
    expect(cold.bodyParams[1]).toBe('your RO service');
    expect(cold.bodyParams[1]).not.toBe('your upcoming visit');
    const withAge = callingColdTemplateFor(
      'service_due',
      'Anil',
      '',
      'hydrogenro',
      callingServiceDueWhenLabel(100)
    );
    expect(withAge.bodyParams).toEqual(['Anil', '3 months since last service']);
  });

  it('passes the last service date into the missed-call cold template', () => {
    const cold = callingColdTemplateFor(
      'missed_call',
      'Anil',
      '',
      'hydrogenro',
      undefined,
      '2026-03-12T10:00:00.000Z'
    );
    expect(cold.bodyParams[1]).toMatch(/12 Mar 2026/);
    expect(cold.bodyParams[1]).not.toBe('not on file yet');
  });

  it('uses the utility purifier-due cold template with last service date', () => {
    const cold = callingColdTemplateFor(
      'water_filter',
      'Anil',
      '',
      'hydrogenro',
      undefined,
      '2026-03-12T10:00:00.000Z'
    );
    expect(cold.name).toBe('svc_wf_service_hro_v4');
    expect(cold.bodyParams[0]).toBe('Anil');
    expect(cold.bodyParams[1]).toMatch(/12 Mar 2026/);
    const eleven = callingColdTemplateFor('water_filter', 'Anil', '', 'elevenro');
    expect(eleven.name).toBe('svc_wf_service_ero_v4');
    expect(eleven.bodyParams[1]).toBe('not on file yet');
  });

  it('treats general, website, and custom as needing an open 24h window', () => {
    expect(callingColdTemplateNeedsOpenWindow('contact')).toBe(true);
    expect(callingColdTemplateNeedsOpenWindow('website')).toBe(true);
    expect(callingColdTemplateNeedsOpenWindow('custom')).toBe(true);
    expect(callingColdTemplateNeedsOpenWindow('filter_due')).toBe(false);
  });
});
