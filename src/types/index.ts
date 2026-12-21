import type { QuotationImageBlock } from '@/lib/quotation-custom-images';

// Customer Types
export interface Customer {
  id: string;
  customerId: string; // Format: C0001, C0002, etc.
  customer_id?: string; // Alternative field name used in database
  fullName: string;
  full_name?: string; // Alternative field name used in database
  phone: string;
  alternatePhone?: string;
  alternate_phone?: string; // Alternative field name used in database
  email: string;
  
  // Address Information
  address: {
    street: string;
    area: string;
    city: string;
    state: string;
    pincode: string;
    landmark?: string;
    visible_address?: string; // One-word identifier for quick recognition
  };
  
  // Location Data (Google Maps Integration)
  location: {
    latitude: number;
    longitude: number;
    formattedAddress: string;
    googlePlaceId?: string;
    googleLocation?: string | null;
  };

  /** Secondary location — same shape as primary address/location fields. */
  alternateAddress?: Customer['address'];
  alternate_address?: Customer['address'];
  alternateLocation?: Customer['location'];
  alternate_location?: Customer['location'];
  alternateVisibleAddress?: string;
  alternate_visible_address?: string;

  /** Equipment at secondary site (when customer has two locations). */
  alternateBrand?: string;
  alternate_brand?: string;
  alternateModel?: string;
  alternate_model?: string;
  alternateServiceType?: 'RO' | 'SOFTENER' | string;
  alternate_service_type?: 'RO' | 'SOFTENER' | string;
  
  // Service Information
  serviceType: 'RO' | 'SOFTENER';
  service_type?: string; // Alternative field name used in database
  brand: string;
  model: string;
  installationDate?: string;
  warrantyExpiry?: string;
  
  // Customer Status
  status: 'ACTIVE' | 'INACTIVE' | 'BLOCKED';
  customerSince: string;
  lastServiceDate?: string;
  
  // Additional Info
  notes?: string;
  behavior?: string; // Customer behavior notes
  preferredTimeSlot?: 'MORNING' | 'AFTERNOON' | 'EVENING' | 'CUSTOM';
  customTime?: string; // Exact time in HH:MM format when preferredTimeSlot is CUSTOM
  preferredLanguage?: 'ENGLISH' | 'HINDI' | 'KANNADA' | 'TAMIL' | 'TELUGU';
  
  // Service Cost Information
  serviceCost?: number;
  costAgreed?: boolean;
  
  // Prefilter Information
  hasPrefilter?: boolean;
  has_prefilter?: boolean; // Alternative field name used in database
  
  // Raw water TDS (ppm) - before RO purification
  rawWaterTds?: number;
  raw_water_tds?: number;

  // Google review status (whether the customer left a Google review)
  has_google_review?: boolean | null;

  /** PREMIUM = highlight name gold; WORST = highlight name red (problem customer). */
  customer_tier?: 'PREMIUM' | 'WORST' | null;

  /** Customer GSTIN when registered under GST (null/empty = no GST). */
  gstNumber?: string | null;
  gst_number?: string | null;
  
  // Timestamps
  createdAt: string;
  updatedAt: string;
}

// Job Types
export interface Job {
  id: string;
  jobNumber: string; // Auto-generated: RO-2024-001
  job_number?: string; // Alternative field name used in database
  
  // Customer Info
  customerId?: string | null; // Nullable for dummy/manual bill entry jobs
  customer_id?: string | null; // Alternative field name used in database, nullable for dummy jobs
  customer?: Customer;
  
  // Service Details
  serviceType: 'RO' | 'SOFTENER';
  service_type?: string; // Alternative field name used in database
  serviceSubType: string; // 'Installation', 'Repair', 'Maintenance'
  service_sub_type?: string; // Alternative field name used in database
  brand: string;
  model: string;
  
  // Assignment
  assignedTechnicianId?: string;
  assigned_technician_id?: string; // Alternative field name used in database
  assignedTechnician?: Technician;
  assignedDate?: string;
  assignedBy?: string; // Admin ID
  
  // Scheduling
  scheduledDate: string;
  scheduled_date?: string; // Alternative field name used in database
  scheduledTimeSlot: 'MORNING' | 'AFTERNOON' | 'EVENING' | 'CUSTOM';
  scheduled_time_slot?: string; // Alternative field name used in database
  /** Admin-set visit sequence for the assigned technician (lower = earlier). */
  visitOrder?: number | null;
  visit_order?: number | null;
  estimatedDuration: number; // minutes
  
  // Location
  serviceAddress: Customer['address'];
  serviceLocation: Customer['location'];
  /** Which customer site this job is for — primary (default) or secondary. */
  serviceSite?: 'primary' | 'secondary';
  service_site?: 'primary' | 'secondary';

  // Status & Progress
  status: 'PENDING' | 'ASSIGNED' | 'EN_ROUTE' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'RESCHEDULED' | 'FOLLOW_UP' | 'DENIED' | string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT' | string;
  
  // Job Details
  description: string;
  requirements: string[];
  estimated_cost: number;
  actual_cost?: number;
  
  // Tracking
  start_time?: string;
  end_time?: string;
  actual_duration?: number;
  
  // Customer Interaction
  customerFeedback?: {
    rating: number;
    comments: string;
    photos?: string[];
  };
  
  // Financial
  payment_status: 'PENDING' | 'PAID' | 'PARTIAL' | 'REFUNDED';
  payment_method?: 'CASH' | 'CARD' | 'UPI' | 'BANK_TRANSFER' | 'PARTIAL' | 'PENDING';
  payment_amount?: number;
  
  // Documents
  beforePhotos?: string[];
  before_photos?: string[]; // Alternative field name used in database
  afterPhotos?: string[];
  after_photos?: string[]; // Alternative field name used in database
  images?: string[]; // General images field used in database
  invoice?: string;
  warranty?: string;
  
  // Follow-up Tracking
  followUpDate?: string;
  followUpTime?: string;
  followUpNotes?: string;
  followUpScheduledBy?: string;
  followUpScheduledAt?: string;
  
  // Denial Tracking
  denialReason?: string;
  deniedBy?: string;
  deniedAt?: string;
  
  // Completion Tracking
  completionNotes?: string;
  completedBy?: string;
  completedAt?: string;
  service_brand?: 'elevenro' | 'hydrogenro' | string;

  /** Raw water TDS (ppm) captured at this visit. Null if not entered / softener. */
  raw_water_tds?: number | null;
  rawWaterTds?: number | null;

  // Timestamps
  createdAt: string;
  updatedAt: string;
}

// Technician Types
export interface Technician {
  id: string;
  fullName: string;
  /** Calling phone shared with customers / primary contact. */
  phone: string;
  /** WhatsApp number for admin→technician messaging only (optional; falls back to phone). */
  whatsappPhone?: string;
  email: string;
  employeeId: string;
  /** Profile photo URL (Settings / ID card). */
  photo?: string;
  
  // Skills & Certifications
  skills: {
    serviceTypes: ('RO' | 'SOFTENER')[];
    certifications: string[];
    experience: number; // in years
    rating: number; // 1-5 stars
  };
  
  // Service Areas
  serviceAreas: {
    pincodes: string[];
    cities: string[];
    maxDistance: number; // in km
  };
  
  // Account: INACTIVE = removed from roster; row kept for history (jobs, payments, analytics).
  account_status?: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';

  /** When false, server-side FCM skips this technician (Settings toggle). Default true. */
  push_notifications_enabled?: boolean;
  /** Per-category FCM toggles for this technician (missing key = on). */
  push_prefs?: Record<string, boolean> | null;
  /** Per-category WhatsApp job-notify toggles (assign/unassign / customer share). */
  whatsapp_prefs?: Record<string, boolean> | null;
  /** Month-end salary-slip WhatsApp (last calendar day ~9 PM IST). Default false. */
  salary_slip_auto_send?: boolean;
  /** Brand-sticker photo step after the bill photo in technician job complete. Default false. */
  brand_sticker_required?: boolean;
  /** When true with brand_sticker_required, the technician cannot skip the sticker photo. Default false. */
  brand_sticker_no_skip?: boolean;

  /** When true, this technician sees visit-order stop numbers on their app. Default false. */
  visit_order_visible?: boolean;
  /** IST date (YYYY-MM-DD) when visit_order_visible was turned on; stale → treated as off. */
  visit_order_visible_on?: string | null;

  // Current Status
  status: 'AVAILABLE' | 'BUSY' | 'OFFLINE' | 'ON_BREAK';
  currentLocation?: {
    latitude: number;
    longitude: number;
    lastUpdated: string;
  };
  
  // Work Schedule
  workSchedule: {
    workingDays: ('MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN')[];
    startTime: string; // "09:00"
    endTime: string; // "18:00"
    breakTime?: {
      start: string;
      end: string;
    };
  };
  
  // Performance Metrics
  performance: {
    totalJobs: number;
    completedJobs: number;
    averageRating: number;
    onTimePercentage: number;
    customerSatisfaction: number;
  };
  
  // Vehicle/Equipment
  vehicle?: {
    type: 'BIKE' | 'CAR' | 'VAN';
    number: string;
    capacity: number; // for parts/tools
  };
  
  // Financial
  salary: {
    baseSalary: number;
    commissionPerJob: number;
    commissionPercentage: number;
    history?: Array<{
      amount: number;
      effectiveFrom: string;
    }>;
  };

  /** Personal payment QR image URL (optional if Dynamic UPI is on). */
  qrCode?: string;
  /** VPA for Dynamic UPI on technician personal QR. */
  upiId?: string;
  payeeName?: string;
  /** Payment phone for Dynamic UPI / share (separate from contact phone). */
  upiPhone?: string;
  dynamicUpiEnabled?: boolean;
  
  // QR Code Visibility
  visibleQrCodes?: string[]; // Array of QR code IDs visible to this technician. Empty = none, ["all"] = all, or specific IDs
  /** Payment QRs held back until the technician says the primary QR failed. */
  backupQrCodeIds?: string[];
  
  // Timestamps
  createdAt: string;
  updatedAt: string;
}

// Job Assignment Request Types
export interface JobAssignmentRequest {
  id: string;
  jobId: string;
  job?: Job; // Populated when fetching with joins
  technicianId: string;
  technician?: Technician; // Populated when fetching with joins
  
  // Request Status
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  
  // Assignment Details
  assignedBy?: string; // Admin ID who sent the request
  assignedAt: string;
  
  // Response Details
  respondedAt?: string;
  responseNotes?: string; // Optional notes from technician
  
  // Timestamps
  createdAt: string;
  updatedAt: string;
}

// Booking Form Types
export interface BookingFormData {
  // Customer Info
  fullName: string;
  phone: string;
  alternatePhone?: string;
  email: string;
  
  // Address
  address: {
    street: string;
    area: string;
    city: string;
    state: string;
    pincode: string;
    landmark?: string;
  };
  
  // Location
  location: {
    latitude: number;
    longitude: number;
    formattedAddress: string;
    googlePlaceId?: string;
  };
  
  // Service Details
  serviceType: 'RO' | 'SOFTENER';
  serviceSubType: 'Service' | 'Installation' | 'Reinstallation' | 'Return Complaint' | 'Return Service' | 'AMC Service' | 'New Purifier Installation' | 'New Softener Installation' | 'Un-Installation' | 'Repair' | 'Maintenance' | 'Inspection';
  brand: string;
  model: string;
  
  // Scheduling
  preferredDate: string;
  preferredTimeSlot: 'MORNING' | 'AFTERNOON' | 'EVENING';
  
  // Additional Info
  description: string;
  urgency: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  preferredLanguage: 'ENGLISH' | 'HINDI' | 'KANNADA' | 'TAMIL' | 'TELUGU';
}

// API Response Types
export interface ApiResponse<T> {
  data: T | null;
  error: string | null;
  success: boolean;
}

// Bill Generation Types
export interface BillItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
  taxRate: number; // GST rate in percentage
  taxAmount: number;
}

export interface CompanyInfo {
  name: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  phone: string;
  email: string;
  gstNumber: string;
  panNumber: string;
  website?: string;
}

export interface BankDetails {
  bankName?: string;
  accountNumber?: string;
  ifscCode?: string;
  branchName?: string;
  accountHolderName?: string;
  accountType?: string;
  upiId?: string;
  note?: string;
}

export interface Bill {
  id: string;
  billNumber: string; // Format: BILL-2024-001
  billDate: string;
  dueDate?: string;
  
  // Company Information
  company: CompanyInfo;
  
  // Customer Information
  customer: {
    id: string;
    name: string;
    address: string;
    city: string;
    state: string;
    pincode: string;
    phone: string;
    /** CRM alternate mobile — used to prefill “Also send to” on PDF WhatsApp. */
    alternate_phone?: string;
    alternatePhone?: string;
    email: string;
    gstNumber?: string;
  };
  
  // Bill Items
  items: BillItem[];
  
  // Financial Summary
  subtotal: number;
  totalTax: number;
  serviceCharge?: number;
  totalAmount: number;
  
  // Payment Information
  paymentStatus: 'PENDING' | 'PAID' | 'OVERDUE' | 'PARTIAL';
  paymentMethod?: 'CASH' | 'CARD' | 'UPI' | 'BANK_TRANSFER' | 'CHEQUE';
  paymentDate?: string;
  /** Amount received toward totalAmount (for PARTIAL / record on agreement PDF). */
  amountPaid?: number;
  
  // Additional Information
  notes?: string;
  /** Heading text used for Additional Info / Notes section on generated PDFs. */
  notesHeading?: string;
  /**
   * Quotation-only: one or more image sections at end of PDF (before signature).
   * Prefer this over legacy customImages / customImagesHeading.
   */
  customImageBlocks?: QuotationImageBlock[];
  /** @deprecated Prefer customImageBlocks */
  customImagesHeading?: string;
  /** @deprecated Prefer customImageBlocks */
  customImages?: string[];
  terms?: string;
  validity?: string; // AMC validity period
  agreementIntro?: string; // AMC agreement introduction text
  bankDetails?: BankDetails;
  
  // Related Job/Service
  jobId?: string;
  serviceType?: 'RO' | 'SOFTENER';
  
  // Timestamps
  createdAt: string;
  updatedAt: string;
}

// Database Table Types (for Supabase) - matches actual schema with snake_case
export interface Database {
  public: {
    Tables: {
      customers: {
        Row: {
          id: string;
          customer_id: string;
          full_name: string;
          phone: string;
          alternate_phone?: string;
          email: string;
          address: any;
          location: any;
          service_type: string;
          brand: string;
          model: string;
          installation_date?: string;
          warranty_expiry?: string;
          status: string;
          customer_since: string;
          last_service_date?: string;
          notes?: string;
          preferred_time_slot?: string;
          preferred_language?: string;
          service_cost?: number;
          cost_agreed?: boolean;
          has_prefilter?: boolean | null;
          customer_tier?: string | null;
          gst_number?: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: Omit<Database['public']['Tables']['customers']['Row'], 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<Database['public']['Tables']['customers']['Row'], 'id' | 'created_at'>>;
      };
      jobs: {
        Row: Job;
        Insert: Omit<Job, 'id' | 'createdAt' | 'updatedAt'>;
        Update: Partial<Omit<Job, 'id' | 'createdAt'>>;
      };
      technicians: {
        Row: {
          id: string;
          full_name: string;
          phone: string;
          whatsapp_phone?: string | null;
          email: string;
          employee_id: string;
          skills: any;
          service_areas: any;
          status: string;
          current_location?: any;
          work_schedule: any;
          performance: any;
          vehicle?: any;
          salary: any;
          qr_code?: string | null;
          upi_id?: string;
          payee_name?: string;
          upi_phone?: string;
          dynamic_upi_enabled?: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: Omit<Database['public']['Tables']['technicians']['Row'], 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<Database['public']['Tables']['technicians']['Row'], 'id' | 'created_at'>>;
      };
      job_assignment_requests: {
        Row: {
          id: string;
          job_id: string;
          technician_id: string;
          status: string;
          assigned_by?: string;
          assigned_at: string;
          responded_at?: string;
          response_notes?: string;
          created_at: string;
          updated_at: string;
        };
        Insert: Omit<Database['public']['Tables']['job_assignment_requests']['Row'], 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<Database['public']['Tables']['job_assignment_requests']['Row'], 'id' | 'created_at'>>;
      };
      bills: {
        Row: Bill;
        Insert: Omit<Bill, 'id' | 'billNumber' | 'createdAt' | 'updatedAt'>;
        Update: Partial<Omit<Bill, 'id' | 'billNumber' | 'createdAt'>>;
      };
      admin_todos: {
        Row: {
          id: string;
          text: string;
          created_at: string;
        };
        Insert: {
          text: string;
        };
        Update: Partial<{
          text: string;
        }>;
      };
      document_drafts: {
        Row: {
          id: string;
          kind: string;
          label: string;
          snapshot: any;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          kind: string;
          label?: string;
          snapshot: any;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<{
          kind: string;
          label: string;
          snapshot: any;
          updated_at: string;
        }>;
      };
      add_customer_drafts: {
        Row: {
          user_id: string;
          payload: any;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          payload: any;
          updated_at?: string;
        };
        Update: Partial<{
          payload: any;
          updated_at: string;
        }>;
      };
      amount_trackers: {
        Row: {
          id: string;
          name: string;
          amount: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name?: string;
          amount?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<{
          name: string;
          amount: number;
          updated_at: string;
        }>;
      };
      booking_abandonments: {
        Row: {
          id: string;
          full_name: string;
          phone: string;
          phone_normalized: string;
          step_reached: number;
          bucket_date: string;
          created_at: string;
          dismissed_at: string | null;
        };
        Insert: {
          full_name: string;
          phone: string;
          phone_normalized: string;
          step_reached: number;
          bucket_date: string;
          dismissed_at?: string | null;
        };
        Update: Partial<{
          full_name: string;
          phone: string;
          dismissed_at: string | null;
        }>;
      };
      customer_job_delete_events: {
        Row: {
          id: string;
          customer_id: string;
          job_id: string | null;
          job_number: string | null;
          job_status: string | null;
          service_type: string | null;
          remark: string | null;
          deleted_by: string | null;
          created_at: string;
        };
        Insert: {
          customer_id: string;
          job_id?: string | null;
          job_number?: string | null;
          job_status?: string | null;
          service_type?: string | null;
          remark?: string | null;
          deleted_by?: string | null;
        };
        Update: Partial<{
          remark: string | null;
        }>;
      };
      reminders: {
        Row: {
          id: string;
          entity_type: 'customer' | 'job' | 'general';
          entity_id: string | null;
          title: string;
          notes: string | null;
          reminder_at: string;
          created_by: string | null;
          created_at: string;
          completed_at: string | null;
          interval_type: 'days' | 'months' | null;
          interval_value: number | null;
          service_status: ServiceReminderStatus | null;
          last_contacted_at: string | null;
          status_note: string | null;
        };
        Insert: {
          entity_type?: 'customer' | 'job' | 'general';
          entity_id?: string | null;
          title: string;
          notes?: string | null;
          reminder_at: string;
          created_by?: string | null;
          completed_at?: string | null;
          interval_type?: 'days' | 'months' | null;
          interval_value?: number | null;
          service_status?: ServiceReminderStatus | null;
          last_contacted_at?: string | null;
          status_note?: string | null;
        };
        Update: Partial<{
          entity_type: string;
          entity_id: string | null;
          title: string;
          notes: string | null;
          reminder_at: string;
          completed_at: string | null;
          interval_type: 'days' | 'months' | null;
          interval_value: number | null;
          service_status: ServiceReminderStatus | null;
          last_contacted_at: string | null;
          status_note: string | null;
        }>;
      };
      website_booking_intent: {
        Row: {
          id: string;
          full_name: string;
          phone: string;
          phone_normalized: string;
          site_key: 'hydrogenro' | 'elevenro' | 'trustflow';
          current_step: number;
          created_at: string;
          updated_at: string;
          dismissed_at: string | null;
          booked_at: string | null;
          booked_job_number: string | null;
          location_label: string | null;
          location_maps_url: string | null;
        };
        Insert: never;
        Update: Partial<{
          dismissed_at: string | null;
          booked_at: string | null;
          booked_job_number: string | null;
        }>;
      };
      website_booking_intent_archive: {
        Row: {
          id: string;
          source_id: string | null;
          full_name: string;
          phone: string;
          phone_normalized: string;
          site_key: 'hydrogenro' | 'elevenro' | 'trustflow';
          current_step: number;
          intent_created_at: string | null;
          intent_updated_at: string | null;
          booked_at: string | null;
          booked_job_number: string | null;
          archived_at: string;
          location_label: string | null;
          location_maps_url: string | null;
        };
        Insert: never;
        Update: never;
      };
    };
    Functions: {
      archive_website_booking_intent: {
        Args: { p_id: string };
        Returns: string;
      };
      upsert_website_booking_intent: {
        Args: {
          p_full_name: string;
          p_phone: string;
          p_phone_normalized: string;
          p_current_step: number;
          p_site_key: string;
          p_client_ip_hash?: string;
          p_quarantined?: boolean;
          p_location_label?: string | null;
          p_location_maps_url?: string | null;
        };
        Returns: undefined;
      };
      mark_website_booking_intent_booked: {
        Args: {
          p_phone_normalized: string;
          p_site_key: string;
          p_job_number: string;
        };
        Returns: undefined;
      };
      get_customer_by_phone_for_booking: {
        Args: { p_phone: string };
        Returns: Database['public']['Tables']['customers']['Row'][];
      };
      create_customer_for_booking: {
        Args: { p_row: Record<string, unknown> };
        Returns: Database['public']['Tables']['customers']['Row'];
      };
      update_customer_for_booking: {
        Args: {
          p_customer_id: string;
          p_phone: string;
          p_updates: Record<string, unknown>;
        };
        Returns: Database['public']['Tables']['customers']['Row'];
      };
    };
  };
}

/** Recurring-service contact outcome tracked on monthly customer reminders. */
export type ServiceReminderStatus =
  | 'pending'
  | 'not_called'
  | 'no_response'
  | 'waiting'
  | 'will_return'
  | 'confirmed'
  | 'job_created';

export interface Reminder {
  id: string;
  entity_type: 'customer' | 'job' | 'general';
  entity_id: string | null;
  title: string;
  notes: string | null;
  reminder_at: string;
  created_by: string | null;
  created_at: string;
  completed_at: string | null;
  interval_type: 'days' | 'months' | null;
  interval_value: number | null;
  service_status?: ServiceReminderStatus | null;
  last_contacted_at?: string | null;
  status_note?: string | null;
}
