import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { db, supabase } from '@/lib/supabase';
import { getLocalFallbackTaxInvoiceNumber, persistTaxInvoiceNumberHint } from '@/lib/tax-invoice-number';
import { Input } from '@/components/ui/input';
import { DatePicker } from '@/components/ui/date-picker';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Trash2, Download, Edit, X, FileText, Save, Printer, Eye, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import { Bill, BillItem, CompanyInfo, Customer } from '@/types';
import { defaultTaxInvoiceType, getCustomerGstNumber, normalizeCustomerGstNumber } from '@/lib/customerGst';
import { normalizeCustomerAddress } from '@/lib/customer-address';
import {
  type EditableNumber,
  displayEditableNumber,
  num,
  parseEditableNumberInput,
} from '@/lib/editable-number-input';

type EditableBillItem = Omit<BillItem, 'quantity' | 'unitPrice'> & {
  quantity: EditableNumber;
  unitPrice: EditableNumber;
};
import {
  getCompanyStateCode,
  getStateNameByCode,
  INDIAN_GST_STATES,
  isIntraStateSupply,
  normalizeGstStateCode,
  placeOfSupplyFromCustomerGstin,
  preparePlaceOfSupplyForSave,
  resolvePlaceOfSupply,
} from '@/lib/indian-state-codes';
import { Checkbox } from '@/components/ui/checkbox';
import DraftToolbar from '@/components/document-drafts/DraftToolbar';
import DocumentGeneratorPageHeader, {
  documentSectionTitleClass,
  DocumentGeneratorActionBar,
  documentGenerateBtnClass,
  documentOutlineBtnClass,
  documentSaveBtnClass,
} from '@/components/DocumentGeneratorPageHeader';
import { mergeEditableCustomer } from '@/lib/document-drafts';
import { taxInvoiceToPreviewHtml, runAfterDialogClose } from '@/lib/document-preview-utils';
import DocumentPreviewDialog from '@/components/document/DocumentPreviewDialog';
import DocumentEmailSendDialog from '@/components/document/DocumentEmailSendDialog';
import DocumentPaymentStatusCard from '@/components/document/DocumentPaymentStatusCard';
import DocumentTermsEditor from '@/components/document/DocumentTermsEditor';
import InventoryItemSearchField from '@/components/document/InventoryItemSearchField';
import RichTextEditor from '@/components/letterhead/RichTextEditor';
import { joinNotesHtml, sanitizeHTML, stripHtmlToText } from '@/lib/sanitize';
import { normalizeRecipientList } from '@/lib/email-recipients';
import { getValidCustomerEmail } from '@/lib/customer-email';
import {
  coerceTermItemsFromSnapshot,
  createDefaultServiceDocumentTerms,
  formatServiceDocumentTermsForPdf,
  serializeTermItems,
  type ServiceDocumentTermItem,
} from '@/lib/service-document-terms';
import {
  getDocumentSealVariantLabel,
  resolveBrandSealSrc,
  resolveDocumentBrandFromData,
  type DocumentBrand,
} from '@/lib/service-brands';
import type { TaxInvoiceEditSnapshot } from '@/lib/tax-invoice-edit-utils';
import {
  DocumentAddressSelector,
  documentAddressForChoice,
  useDocumentSiteAddress,
} from '@/components/document/DocumentAddressSelector';
import AiDocumentDraftAssistant from '@/components/document-ai/AiDocumentDraftAssistant';
import {
  type DocumentPaymentStatus,
  documentPaymentSummaryClass,
  documentPaymentSummaryLabel,
  isDocumentPaymentStatus,
  resolveDocumentPayment,
  validatePartialPaymentAmount,
  validatePaymentDueDate,
} from '@/lib/document-payment';
import { resolveDocumentPaymentDueDate } from '@/lib/documentPaymentDueDate';

// Helper function to convert number to words
function numberToWords(num: number): string {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  
  if (num === 0) return 'Zero';
  
  const convertHundreds = (n: number): string => {
    if (n === 0) return '';
    if (n < 20) return ones[n] + ' ';
    if (n < 100) return tens[Math.floor(n / 10)] + ' ' + ones[n % 10] + ' ';
    return ones[Math.floor(n / 100)] + ' Hundred ' + convertHundreds(n % 100);
  };
  
  let result = '';
  let remaining = Math.floor(num);
  
  if (remaining >= 10000000) {
    result += convertHundreds(Math.floor(remaining / 10000000)) + 'Crore ';
    remaining %= 10000000;
  }
  if (remaining >= 100000) {
    result += convertHundreds(Math.floor(remaining / 100000)) + 'Lakh ';
    remaining %= 100000;
  }
  if (remaining >= 1000) {
    result += convertHundreds(Math.floor(remaining / 1000)) + 'Thousand ';
    remaining %= 1000;
  }
  if (remaining > 0) {
    result += convertHundreds(remaining);
  }
  
  const paise = Math.round((num - Math.floor(num)) * 100);
  const words = result.trim() + ' Rupees';
  if (paise > 0) {
    return words + ' and ' + paise + ' Paise Only';
  }
  return words + ' Only';
}

interface TaxInvoiceGeneratorProps {
  customer?: Customer;
  onPrint?: (bill: Bill, action?: 'print' | 'pdf') => void;
  onTaxInvoiceSaved?: () => void;
  embedded?: boolean;
  initialAiInstruction?: string | null;
  /** Edit mode — loads snapshot and updates existing row instead of creating. */
  editInvoiceId?: string;
  initialEditSnapshot?: TaxInvoiceEditSnapshot;
  initialCompanyInfo?: CompanyInfo;
  editCustomerId?: string | null;
  /** View-only — same layout as generate, fields disabled, no save. */
  readOnly?: boolean;
}

const defaultCompanyInfo: CompanyInfo = {
  name: "Authorised Service Franchise",
  address: "Ground Floor, 13, 4th Main Road, Next To Jain Temple,Seshadripuram, Kumara Park West",
  city: "Bengaluru",
  state: "Karnataka",
  pincode: "560020",
  phone: "9886944288",
  email: "mail@hydrogenro.com",
  gstNumber: "29LIJPS5140P1Z6",
  panNumber: "LIJPS5140P",
  website: "hydrogenro.com"
};

const defaultBankDetails = {
  bankName: "HDFC Bank",
  accountNumber: "50200095252857",
  ifscCode: "HDFC0001048",
  branchName: "BOMMANAHALLY",
  accountHolderName: "HYDROGEN RO",
  accountType: "Current Account",
  upiId: "",
  note: "Account Type: Current Account. Please share the payment confirmation once the transfer is complete."
};
// Removed preset - invoice numbers are now generated dynamically

const defaultTaxInvoiceItems: BillItem[] = [
  {
    id: '1',
    description: 'RO Water Purifier Installation',
    quantity: 1,
    unitPrice: 15000,
    total: 17700, // Base + GST
    taxRate: 18, // Default 18% GST
    taxAmount: 2700,
    hsnCode: '8421' // Default HSN code
  }
];

export default function TaxInvoiceGenerator({
  customer,
  onPrint,
  onTaxInvoiceSaved,
  embedded = false,
  initialAiInstruction,
  editInvoiceId,
  initialEditSnapshot,
  initialCompanyInfo,
  editCustomerId,
  readOnly = false,
}: TaxInvoiceGeneratorProps) {
  // Safe customer data extraction (search/slim rows may have string address or missing fields)
  const customerName = customer?.fullName || (customer as any)?.full_name || '';
  const customerPhone = typeof customer?.phone === 'string' ? customer.phone : (customer as any)?.phone || '';
  const customerEmail = customer?.email || '';
  const customerAddress = normalizeCustomerAddress(customer?.address);
  const customerGst = getCustomerGstNumber(customer);
  const customerServiceType = customer?.serviceType || 'RO';

  // Get preview invoice number (doesn't increment - just shows what the next number would be)
  const getPreviewInvoiceNumber = async (): Promise<string> => {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const prefix = `INV-${year}-${month}`;

    try {
      const { data: rpcNumber, error: rpcError } = await db.taxInvoices.getNextInvoiceNumber();
      if (!rpcError && rpcNumber) {
        persistTaxInvoiceNumberHint(rpcNumber);
        return rpcNumber;
      }
    } catch (error) {
      console.warn('Failed to fetch next invoice number from server, trying fallback query:', error);
    }

    try {
      const { data: latest, error } = await db.taxInvoices.getLatestInvoiceNumberForPrefix(prefix);

      if (!error && latest) {
        const match = latest.match(/\d{3}$/);
        if (match) {
          const nextNumber = parseInt(match[0], 10) + 1;
          const next = `${prefix}-${String(nextNumber).padStart(3, '0')}`;
          persistTaxInvoiceNumberHint(next);
          return next;
        }
      }
    } catch (error) {
      console.warn('Failed to query latest invoice number, using localStorage fallback:', error);
    }

    // Fallback: localStorage counter for this month
    return getLocalFallbackTaxInvoiceNumber(now);
  };

  // Get next invoice number for actual saving (only called when saving)
  const getNextInvoiceNumberForSave = async (): Promise<string> => {
    // Use the same logic as preview, but this ensures we get the latest number at save time
    return await getPreviewInvoiceNumber();
  };

  // State management
  const [billNumber, setBillNumber] = useState(() => getLocalFallbackTaxInvoiceNumber());
  const billNumberEditedRef = useRef(false);
  const [billDate, setBillDate] = useState(new Date().toISOString().split('T')[0]);
  const [signatureDate, setSignatureDate] = useState('');
  const [company, setCompany] = useState<CompanyInfo>(defaultCompanyInfo);
  
  // Initialize signature date with bill date on mount and when bill date changes (if not manually set)
  useEffect(() => {
    if (!signatureDate) {
      setSignatureDate(billDate);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billDate]);
  const [items, setItems] = useState<EditableBillItem[]>(defaultTaxInvoiceItems);
  const [notes, setNotes] = useState<string[]>([]);
  const [newNote, setNewNote] = useState('');
  const [notesHeading, setNotesHeading] = useState('Additional Info');
  const [editingNoteIndex, setEditingNoteIndex] = useState<number | null>(null);
  const [validityNote, setValidityNote] = useState('This tax invoice is valid for 30 days from the date of issue. Prices are subject to change without prior notice.');
  const [showValidityNote, setShowValidityNote] = useState(false);
  const [termItems, setTermItems] = useState<ServiceDocumentTermItem[]>(() =>
    createDefaultServiceDocumentTerms()
  );
  const termsForPdf = useMemo(() => formatServiceDocumentTermsForPdf(termItems), [termItems]);
  const [serviceCharge, setServiceCharge] = useState<EditableNumber>(0);
  const [isEditingNotes, setIsEditingNotes] = useState(true);
  
  // GST-specific state (all Indian states / UTs)
  const initialPos = resolvePlaceOfSupply({
    customerState: customerAddress.state,
    customerGstin: customerGst,
  });
  const [placeOfSupply, setPlaceOfSupply] = useState(initialPos.name);
  const [placeOfSupplyCode, setPlaceOfSupplyCode] = useState(initialPos.code);
  /** Skip GSTIN→state auto-select while restoring a draft / editing a saved invoice. */
  const skipGstPlaceOfSupplyAutoRef = useRef(Boolean(editInvoiceId));

  const companyStateCode = getCompanyStateCode(company);

  const handlePlaceOfSupplyCodeChange = (value: string) => {
    skipGstPlaceOfSupplyAutoRef.current = false;
    const code = normalizeGstStateCode(value);
    setPlaceOfSupplyCode(code);
    const stateName = getStateNameByCode(code);
    if (stateName) setPlaceOfSupply(stateName);
  };

  const handlePlaceOfSupplySelect = (code: string) => {
    skipGstPlaceOfSupplyAutoRef.current = false;
    setPlaceOfSupplyCode(code);
    const stateName = getStateNameByCode(code);
    if (stateName) setPlaceOfSupply(stateName);
  };
  const [reverseCharge, setReverseCharge] = useState(false);
  const [eWayBillNo, setEWayBillNo] = useState('');
  const [transportMode, setTransportMode] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [previewBill, setPreviewBill] = useState<Bill | null>(null);
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const [emailSendContext, setEmailSendContext] = useState<{
    bill: Bill;
    brand: DocumentBrand;
    defaultRecipients: string[];
    dueDateIso: string;
  } | null>(null);
  const [roundOff, setRoundOff] = useState(true);
  const [customerGstRequired, setCustomerGstRequired] = useState(false);
  /** Set when the user, a draft, or a saved invoice picks B2B/B2C. */
  const invoiceTypeChosenRef = useRef(Boolean(editInvoiceId));
  const [invoiceType, setInvoiceType] = useState<'B2B' | 'B2C'>(
    editInvoiceId ? 'B2C' : defaultTaxInvoiceType(customerGst)
  );
  const [bankDetails, setBankDetails] = useState(defaultBankDetails);
  const [showBankDetails, setShowBankDetails] = useState(false);
  const [showComputerGeneratedText, setShowComputerGeneratedText] = useState(true);
  const [showFooterText, setShowFooterText] = useState(true);
  const [showDigitallySignedText, setShowDigitallySignedText] = useState(false);
  const [sealVariant, setSealVariant] = useState<'sign' | 'stamp'>('sign');
  
  // DSC (Digital Signature Certificate) options
  const [useDSC, setUseDSC] = useState(false);
  const [dscAuthorizedSignatory, setDscAuthorizedSignatory] = useState('Authorized Signatory');
  const [dscNameDesignation, setDscNameDesignation] = useState('Srujan - Proprietor');
  const [dscCompanyName, setDscCompanyName] = useState('Hydrogen RO');
  const [dscBoxWidth, setDscBoxWidth] = useState(75); // Default width in mm
  const [dscBoxHeight, setDscBoxHeight] = useState(22.5); // Default height in mm
  
  // Auto-deselect "Computer Generated Invoice" and enable "Digitally Signed Invoice" when DSC is enabled
  useEffect(() => {
    if (useDSC) {
      setShowComputerGeneratedText(false);
      setShowDigitallySignedText(true);
    }
     
  }, [useDSC]);
  
  const [poNumber, setPONumber] = useState('');
  const [showPONumber, setShowPONumber] = useState(false);
  const [poNumberRequired, setPONumberRequired] = useState(false); // For government entities
  const [paymentDueDate, setPaymentDueDate] = useState('');
  const [paymentStatus, setPaymentStatus] = useState<DocumentPaymentStatus>('PAID');
  const [amountReceived, setAmountReceived] = useState<EditableNumber>(0);
  const [deliveryAddress, setDeliveryAddress] = useState({
    street: '',
    area: '',
    city: '',
    state: '',
    pincode: ''
  });
  const [showDeliveryAddress, setShowDeliveryAddress] = useState(false);

  // Auto-set customer GST required based on invoice type
  useEffect(() => {
    if (invoiceType === 'B2B') {
      setCustomerGstRequired(true);
    } else {
      setCustomerGstRequired(false);
      // Clear GST if switching to B2C
      setEditableCustomer(prev => ({ ...prev, gst: prev.gst || '' }));
    }
  }, [invoiceType]);

  // Update invoice number when component mounts (preview only - doesn't reserve number)
  useEffect(() => {
    if (editInvoiceId) return;
    let isMounted = true;
    getPreviewInvoiceNumber().then((invoiceNumber) => {
      if (!isMounted || billNumberEditedRef.current) return;
      setBillNumber(invoiceNumber);
    });
    return () => {
      isMounted = false;
    };
  }, [editInvoiceId]); // Only run once on mount for new invoices

  // Load existing invoice in edit mode — placed after applyDraftSnapshot below.

  // Editable customer information state
  const [isEditingCustomer, setIsEditingCustomer] = useState(true);
  const { addressChoice, setAddressChoice, selectSite, markAddressEdited, isAddressEdited } =
    useDocumentSiteAddress(customer?.id);
  const [editableCustomer, setEditableCustomer] = useState({
    name: customerName || '',
    phone: customerPhone || '',
    email: customerEmail || '',
    gst: customerGst || '',
    address: {
      street: customerAddress.street || '',
      area: customerAddress.area || '',
      city: customerAddress.city || '',
      state: customerAddress.state || '',
      pincode: customerAddress.pincode || ''
    }
  });

  useEffect(() => {
    if (!customer || editInvoiceId || isAddressEdited()) return;
    const name = customer.fullName || (customer as any)?.full_name || '';
    const phone = typeof customer.phone === 'string' ? customer.phone : (customer as any)?.phone || '';
    const email = customer.email || '';
    const gst = getCustomerGstNumber(customer);
    const addr = documentAddressForChoice(customer, addressChoice);
    setEditableCustomer((prev) => ({
      name: name || prev.name,
      phone: phone || prev.phone,
      email: email || prev.email,
      gst: gst || prev.gst,
      address: {
        street: addr.street,
        area: addr.area,
        city: addr.city,
        state: addr.state,
        pincode: addr.pincode,
      },
    }));
  }, [customer, editInvoiceId, addressChoice]);

  // GSTIN often arrives after the form opens (document customer fetch).
  useEffect(() => {
    if (editInvoiceId || invoiceTypeChosenRef.current) return;
    const gst = getCustomerGstNumber(customer) || editableCustomer.gst;
    if (defaultTaxInvoiceType(gst) === 'B2B') setInvoiceType('B2B');
  }, [customer, editInvoiceId, editableCustomer.gst]);

  const editAddress = normalizeCustomerAddress(editableCustomer.address);

  const patchInvoiceAddress = (field: 'street' | 'area' | 'city' | 'state' | 'pincode', value: string) => {
    markAddressEdited();
    setEditableCustomer((prev) => ({
      ...prev,
      address: { ...normalizeCustomerAddress(prev.address), [field]: value },
    }));
  };

  // Auto-select place of supply / state code from customer GSTIN (first 2 digits)
  useEffect(() => {
    if (skipGstPlaceOfSupplyAutoRef.current) return;
    const fromGst = placeOfSupplyFromCustomerGstin(editableCustomer.gst);
    if (!fromGst) return;
    setPlaceOfSupplyCode((prev) => (prev === fromGst.code ? prev : fromGst.code));
    setPlaceOfSupply((prev) => (prev === fromGst.name ? prev : fromGst.name));
  }, [editableCustomer.gst]);

  // Calculate totals with GST (after discounts)
  const subtotal = items.reduce((sum, item) => {
    const baseAmount = num(item.quantity) * num(item.unitPrice);
    const discount = (item as any).discount || 0;
    return sum + Math.max(0, baseAmount - discount);
  }, 0); // Taxable amount after discounts
  const totalDiscount = items.reduce((sum, item) => sum + ((item as any).discount || 0), 0);
  const totalTax = items.reduce((sum, item) => sum + item.taxAmount, 0);
  
  // Intra-state = same GST state code as registered business (Karnataka 29)
  const isIntraState = isIntraStateSupply(
    companyStateCode,
    placeOfSupplyCode,
    company.state,
    placeOfSupply
  );
  
  // Calculate GST breakup by rate (after discounts)
  const calculateGSTBreakup = () => {
    const gstByRate: Record<number, { taxableAmount: number; taxAmount: number }> = {};
    
    items.forEach(item => {
      if (item.taxRate > 0) {
        const baseAmount = num(item.quantity) * num(item.unitPrice);
        const discount = (item as any).discount || 0;
        const taxableAmount = Math.max(0, baseAmount - discount);
        if (!gstByRate[item.taxRate]) {
          gstByRate[item.taxRate] = { taxableAmount: 0, taxAmount: 0 };
        }
        gstByRate[item.taxRate].taxableAmount += taxableAmount;
        gstByRate[item.taxRate].taxAmount += item.taxAmount;
      }
    });
    
    return gstByRate;
  };
  
  const gstBreakup = calculateGSTBreakup();
  
  // Calculate CGST, SGST (for intra-state) or IGST (for inter-state)
  const calculateTaxSplit = () => {
    if (isIntraState) {
      // Intra-state: CGST + SGST (each half of GST)
      return {
        cgst: totalTax / 2,
        sgst: totalTax / 2,
        igst: 0
      };
    } else {
      // Inter-state: IGST (full GST)
      return {
        cgst: 0,
        sgst: 0,
        igst: totalTax
      };
    }
  };
  
  const taxSplit = calculateTaxSplit();
  
  // Calculate total with round off
  let calculatedTotal = subtotal + num(serviceCharge) + totalTax;
  let finalRoundOff = 0;
  
  if (roundOff) {
    finalRoundOff = Math.round(calculatedTotal) - calculatedTotal;
    calculatedTotal = Math.round(calculatedTotal);
  }
  
  const totalAmount = calculatedTotal;

  useEffect(() => {
    if (paymentStatus === 'PAID') {
      setAmountReceived(totalAmount);
    } else if (paymentStatus === 'PENDING') {
      setAmountReceived(0);
    }
  }, [paymentStatus, totalAmount]);

  useEffect(() => {
    if (paymentStatus !== 'PENDING' && paymentStatus !== 'PARTIAL') return;
    if (paymentDueDate.trim()) return;
    let cancelled = false;
    void (async () => {
      const due = await resolveDocumentPaymentDueDate({
        customerId: customer?.id,
      });
      if (!cancelled && due) setPaymentDueDate(due);
    })();
    return () => {
      cancelled = true;
    };
  }, [paymentStatus, customer?.id, paymentDueDate]);

  const resolvedPayment = resolveDocumentPayment({
    paymentStatus,
    totalAmount,
    amountPaid: num(amountReceived),
  });

  // Invoice number generation is now handled by getNextInvoiceNumber() function

  const addItem = () => {
    const newItem: EditableBillItem = {
      id: Date.now().toString(),
      description: '',
      quantity: 1,
      unitPrice: '',
      total: 0,
      taxRate: 18, // Default 18% GST
      taxAmount: 0,
      hsnCode: '8421', // Default HSN code for water purification equipment
      discount: 0 // Default discount
    } as EditableBillItem & { hsnCode: string; discount: number };
    setItems([...items, newItem]);
  };

  const removeItem = (id: string) => {
    if (items.length > 1) {
      setItems(items.filter(item => item.id !== id));
    }
  };

  const addNote = () => {
    if (stripHtmlToText(newNote)) {
      setNotes([...notes, newNote.trim()]);
      setNewNote('');
    }
  };

  const editNote = (index: number) => {
    setEditingNoteIndex(index);
    setNewNote(notes[index]);
  };

  const updateNote = () => {
    if (editingNoteIndex !== null && stripHtmlToText(newNote)) {
      const updatedNotes = [...notes];
      updatedNotes[editingNoteIndex] = newNote.trim();
      setNotes(updatedNotes);
      setEditingNoteIndex(null);
      setNewNote('');
    }
  };

  const removeNote = (index: number) => {
    setNotes(notes.filter((_, i) => i !== index));
  };

  const cancelEdit = () => {
    setEditingNoteIndex(null);
    setNewNote('');
  };

  const updateItem = (
    id: string,
    field: keyof EditableBillItem,
    value: string | number | EditableNumber
  ) => {
    setItems(items.map(item => {
      if (item.id === id) {
        const updatedItem = { ...item, [field]: value };
        
        // Recalculate totals when quantity, unitPrice, or taxRate changes
        if (field === 'quantity' || field === 'unitPrice' || field === 'taxRate') {
          const baseTotal = num(updatedItem.quantity) * num(updatedItem.unitPrice);
          updatedItem.taxAmount = Math.round((baseTotal * updatedItem.taxRate) / 100);
          updatedItem.total = baseTotal + updatedItem.taxAmount;
        }
        
        return updatedItem;
      }
      return item;
    }));
  };

  const normalizedItems: BillItem[] = items.map((item) => ({
    ...item,
    quantity: num(item.quantity),
    unitPrice: num(item.unitPrice),
  }));

  const notesList = notes;

  // Function to save invoice to database
  const handleSaveToDatabase = async () => {
    if (readOnly) return;
    if (!customer && !editInvoiceId) {
      toast.error('Please select a customer first');
      return;
    }

    if (!billNumber.trim()) {
      toast.error('Please enter an invoice number');
      return;
    }

    // Validate B2B invoice requires customer GST
    if (invoiceType === 'B2B' && !editableCustomer.gst) {
      toast.error('Customer GSTIN is mandatory for B2B invoices. Please enter customer GST number.');
      return;
    }

    const partialError = validatePartialPaymentAmount(
      paymentStatus,
      resolvedPayment.paid,
      totalAmount
    );
    if (partialError) {
      toast.error(partialError);
      return;
    }

    const dueError = validatePaymentDueDate(paymentStatus, paymentDueDate);
    if (dueError) {
      toast.error(dueError);
      return;
    }

    const posForSave = preparePlaceOfSupplyForSave({
      placeName: placeOfSupply,
      placeCode: placeOfSupplyCode,
      supplierStateCode: companyStateCode,
      supplierStateName: company.state,
    });

    if (!posForSave.isValid) {
      toast.error('Please select a valid place of supply (pick a state from the list or enter a 2-digit GST state code).');
      return;
    }

    const saveIsIntraState = posForSave.isIntraState;
    const saveTaxSplit = saveIsIntraState
      ? { cgst: totalTax / 2, sgst: totalTax / 2, igst: 0 }
      : { cgst: 0, sgst: 0, igst: totalTax };

    setIsSaving(true);

    try {
      // Check authentication status (for better error messages)
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        console.log('No authentication session found, attempting anonymous insert');
      }

      // Check if invoice number already exists and fetch new one if needed (create only)
      if (!editInvoiceId) {
        try {
          const { exists: invoiceExists, error: checkError } = await db.taxInvoices.checkInvoiceNumberExists(billNumber);
          if (checkError) {
            console.warn('Could not check for duplicate invoice number:', checkError);
          } else if (invoiceExists) {
            console.log(`Invoice number ${billNumber} already exists, fetching new number...`);
            const newInvoiceNumber = await getNextInvoiceNumberForSave();
            setBillNumber(newInvoiceNumber);
            toast.info(`Invoice number updated to ${newInvoiceNumber} (previous number was already used)`);
          }
        } catch (checkErr) {
          console.warn('Error checking duplicate invoice number:', checkErr);
        }
      } else {
        const { exists: invoiceExists } = await db.taxInvoices.checkInvoiceNumberExists(
          billNumber,
          editInvoiceId
        );
        if (invoiceExists) {
          toast.error('Invoice number already exists. Please use a different number.');
          setIsSaving(false);
          return;
        }
      }

      // Ensure customer_address is a valid JSONB object (not empty)
      const customerAddress = {
        street: editAddress.street,
        area: editAddress.area,
        city: editAddress.city,
        state: editAddress.state,
        pincode: editAddress.pincode,
      };

      // Ensure notes is an array
      const notesArray = Array.isArray(notes) ? notes : [];

      const savePayload = {
        invoice_number: billNumber,
        invoice_date: billDate,
        invoice_type: invoiceType,
        customer_id: editCustomerId ?? customer?.id ?? null,
        customer_name: editableCustomer.name || 'Unknown Customer',
        customer_address: customerAddress,
        customer_phone: editableCustomer.phone || null,
        customer_email: editableCustomer.email || null,
        customer_gstin: editableCustomer.gst || null,
        company_info: company,
        items: normalizedItems,
        place_of_supply: posForSave.name,
        place_of_supply_code: posForSave.code,
        is_intra_state: saveIsIntraState,
        reverse_charge: reverseCharge || false,
        e_way_bill_no: eWayBillNo || null,
        transport_mode: transportMode || null,
        vehicle_no: vehicleNo || null,
        subtotal: subtotal || 0,
        total_discount: totalDiscount || 0,
        service_charge: num(serviceCharge),
        total_tax: totalTax || 0,
        cgst: saveTaxSplit.cgst || 0,
        sgst: saveTaxSplit.sgst || 0,
        igst: saveTaxSplit.igst || 0,
        round_off: finalRoundOff || 0,
        total_amount: totalAmount || 0,
        gst_breakup: gstBreakup || {},
        invoice_details: {
          invoiceType,
          poNumber: showPONumber ? poNumber : null,
          poNumberRequired,
          paymentDueDate,
          paymentStatus: resolvedPayment.status,
          amountPaid: resolvedPayment.paid,
          balanceDue: resolvedPayment.balance,
          deliveryAddress: showDeliveryAddress ? deliveryAddress : null,
          totalDiscount,
          companyStateCode,
          placeOfSupply: posForSave.name,
          placeOfSupplyCode: posForSave.code,
          sealVariant,
          showComputerGeneratedText,
          showFooterText,
          showDigitallySignedText,
          signatureDate: signatureDate || billDate,
          useDSC,
          dscAuthorizedSignatory,
          dscNameDesignation,
          dscCompanyName,
          dscBoxWidth,
          dscBoxHeight,
        },
        bank_details: bankDetails || {},
        notes: notesArray,
        terms: termsForPdf || '',
        validity_note: validityNote || null,
        service_type: customerServiceType || 'RO',
      };

      const { data: savedInvoice, error: saveError } = editInvoiceId
        ? await db.taxInvoices.update(editInvoiceId, savePayload)
        : await db.taxInvoices.create(savePayload);

      if (saveError) {
        console.error('Database save error details:', {
          error: saveError,
          message: saveError.message,
          details: saveError.details,
          hint: saveError.hint,
          code: saveError.code
        });
        throw new Error(saveError.message || saveError.details || 'Failed to save invoice to database');
      }

      // Keep form in sync with normalized values written to the DB
      setPlaceOfSupply(posForSave.name);
      setPlaceOfSupplyCode(posForSave.code);
      
      if (editInvoiceId) {
        window.dispatchEvent(new CustomEvent('taxInvoiceUpdated'));
        toast.success('Invoice updated successfully', {
          description: `Invoice ${billNumber} has been saved.`,
        });
        onTaxInvoiceSaved?.();
        return;
      }

      // Also save to localStorage as backup with month/year pattern
      const now = new Date();
      const year = now.getFullYear();
      const month = String(now.getMonth() + 1).padStart(2, '0');
      const storageKey = `lastTaxInvoiceNumber_${year}_${month}`;
      localStorage.setItem(storageKey, billNumber);
      
      // Fetch next invoice number for the next invoice (only after successful save)
      const nextInvoiceNumber = await getNextInvoiceNumberForSave();
      setBillNumber(nextInvoiceNumber);
      
      // Trigger a custom event to refresh GST invoices page if open
      window.dispatchEvent(new CustomEvent('taxInvoiceCreated'));
      
      toast.success('Invoice saved to database successfully', {
        description: `Invoice ${billNumber} has been saved with all details.`
      });

      // Notify parent to refresh if needed
      if (onTaxInvoiceSaved) {
        onTaxInvoiceSaved();
      }
    } catch (error: any) {
      console.error('Error saving invoice to database:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      toast.error('Failed to save invoice to database', {
        description: errorMessage || 'Please try again or contact support.'
      });
    } finally {
      setIsSaving(false);
    }
  };

  const buildTaxInvoiceExportBill = (): Bill | null => {
    if (!customer) {
      toast.error('Please select a customer first');
      return null;
    }

    if (invoiceType === 'B2B' && !editableCustomer.gst) {
      toast.error('Customer GSTIN is mandatory for B2B invoices. Please enter customer GST number.');
      return null;
    }

    if (showPONumber && poNumberRequired && !poNumber.trim()) {
      toast.error('PO Number / Work Order Number is required for government entities');
      return null;
    }

    const partialError = validatePartialPaymentAmount(
      paymentStatus,
      resolvedPayment.paid,
      totalAmount
    );
    if (partialError) {
      toast.error(partialError);
      return null;
    }

    const dueError = validatePaymentDueDate(paymentStatus, paymentDueDate);
    if (dueError) {
      toast.error(dueError);
      return null;
    }

    const bill: Bill = {
      id: Date.now().toString(),
      billNumber,
      billDate,
      company,
      customer: {
        id: customer.id || '',
        name: editableCustomer.name,
        address: [editAddress.street, editAddress.area].filter(Boolean).join(', '),
        city: editAddress.city || '',
        state: editAddress.state || '',
        pincode: editAddress.pincode || '',
        phone: editableCustomer.phone,
        alternate_phone:
          String(customer?.alternate_phone || customer?.alternatePhone || '').trim() || undefined,
        email: editableCustomer.email,
        gstNumber: editableCustomer.gst
      },
      items: normalizedItems,
      subtotal,
      totalTax,
      serviceCharge: num(serviceCharge),
      totalAmount,
      paymentStatus: resolvedPayment.status,
      amountPaid: resolvedPayment.paid,
      paymentMethod: 'CASH',
      notes: joinNotesHtml(notes),
      notesHeading,
      terms: showValidityNote ? `${validityNote}\n\n${termsForPdf}` : termsForPdf,
      serviceType: customerServiceType,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    } as Bill;

    (bill as Bill & { gstData?: object }).gstData = {
      placeOfSupply,
      placeOfSupplyCode,
      companyStateCode,
      isIntraState,
      gstBreakup,
      taxSplit,
      reverseCharge,
      eWayBillNo,
      transportMode,
      vehicleNo,
      roundOff: finalRoundOff,
      customerGstRequired: invoiceType === 'B2B'
    };

    (bill as Bill & { bankDetails?: object }).bankDetails = showBankDetails ? bankDetails : undefined;

    (bill as Bill & { pdfOptions?: object }).pdfOptions = {
      showComputerGeneratedText,
      showFooterText,
      showDigitallySignedText,
      signatureDate: signatureDate || billDate,
      sealVariant,
    };

    if (useDSC) {
      (bill as Bill & { dscData?: object }).dscData = {
        authorizedSignatory: dscAuthorizedSignatory,
        nameDesignation: dscNameDesignation,
        companyName: dscCompanyName,
        signatureDate: signatureDate || billDate,
        boxWidth: dscBoxWidth,
        boxHeight: dscBoxHeight
      };
    }

    (bill as Bill & { invoiceDetails?: object }).invoiceDetails = {
      invoiceType,
      poNumber: showPONumber ? poNumber : null,
      poNumberRequired,
      paymentDueDate,
      paymentStatus: resolvedPayment.status,
      amountPaid: resolvedPayment.paid,
      balanceDue: resolvedPayment.balance,
      deliveryAddress: showDeliveryAddress ? deliveryAddress : null,
      totalDiscount
    };

    return bill;
  };

  const handlePreview = () => {
    const bill = buildTaxInvoiceExportBill();
    if (!bill) return;
    setPreviewBill(bill);
    setPreviewHtml(taxInvoiceToPreviewHtml(bill));
    setPreviewOpen(true);
  };

  const handlePrint = async (action: 'print' | 'pdf' = 'print') => {
    const bill = buildTaxInvoiceExportBill();
    if (!bill) return;
    onPrint?.(bill, action);
  };

  const openEmailSendDialog = (bill: Bill) => {
    const brand = resolveDocumentBrandFromData({ company });
    const defaultRecipients = normalizeRecipientList(
      getValidCustomerEmail(editableCustomer.email) ? [editableCustomer.email] : []
    );
    setEmailSendContext({
      bill,
      brand,
      defaultRecipients,
      dueDateIso: signatureDate || billDate,
    });
    setEmailDialogOpen(true);
  };

  const handleEmailCustomer = () => {
    const bill = buildTaxInvoiceExportBill();
    if (!bill) return;
    openEmailSendDialog(bill);
  };

  // ---- Draft snapshot / restore -----------------------------------------------
  // Snapshot ONLY the locally-edited fields. Networked state (e.g. nextInvoice
  // number reservation, "isSaving" flag) is intentionally excluded.
  const getDraftSnapshot = () => ({
    v: 1,
    billNumber,
    billDate,
    signatureDate,
    items,
    notes,
    notesHeading,
    validityNote,
    showValidityNote,
    termItems: serializeTermItems(termItems),
    terms: termsForPdf,
    serviceCharge,
    placeOfSupply,
    placeOfSupplyCode,
    reverseCharge,
    eWayBillNo,
    transportMode,
    vehicleNo,
    roundOff,
    customerGstRequired,
    invoiceType,
    bankDetails,
    showBankDetails,
    showComputerGeneratedText,
    showFooterText,
    showDigitallySignedText,
    sealVariant,
    useDSC,
    dscAuthorizedSignatory,
    dscNameDesignation,
    dscCompanyName,
    dscBoxWidth,
    dscBoxHeight,
    poNumber,
    showPONumber,
    poNumberRequired,
    paymentDueDate,
    paymentStatus,
    amountReceived: num(amountReceived),
    deliveryAddress,
    showDeliveryAddress,
    addressChoice,
    editableCustomer,
  });

  const applyDraftSnapshot = (snap: ReturnType<typeof getDraftSnapshot>) => {
    if (!snap || typeof snap !== 'object') return;
    skipGstPlaceOfSupplyAutoRef.current = true;
    if (typeof snap.billNumber === 'string') {
      billNumberEditedRef.current = true;
      setBillNumber(snap.billNumber);
    }
    if (typeof snap.billDate === 'string') setBillDate(snap.billDate);
    if (typeof snap.signatureDate === 'string') setSignatureDate(snap.signatureDate);
    if (Array.isArray(snap.items)) setItems(snap.items as BillItem[]);
    if (Array.isArray(snap.notes)) setNotes(snap.notes as string[]);
    if (typeof snap.notesHeading === 'string') setNotesHeading(snap.notesHeading);
    if (typeof snap.validityNote === 'string') setValidityNote(snap.validityNote);
    if (typeof snap.showValidityNote === 'boolean') setShowValidityNote(snap.showValidityNote);
    setTermItems(coerceTermItemsFromSnapshot(snap));
    if (typeof snap.serviceCharge === 'number') setServiceCharge(snap.serviceCharge);
    if (typeof snap.placeOfSupply === 'string') setPlaceOfSupply(snap.placeOfSupply);
    if (typeof snap.placeOfSupplyCode === 'string') setPlaceOfSupplyCode(snap.placeOfSupplyCode);
    if (typeof snap.reverseCharge === 'boolean') setReverseCharge(snap.reverseCharge);
    if (typeof snap.eWayBillNo === 'string') setEWayBillNo(snap.eWayBillNo);
    if (typeof snap.transportMode === 'string') setTransportMode(snap.transportMode);
    if (typeof snap.vehicleNo === 'string') setVehicleNo(snap.vehicleNo);
    if (typeof snap.roundOff === 'boolean') setRoundOff(snap.roundOff);
    if (typeof snap.customerGstRequired === 'boolean') setCustomerGstRequired(snap.customerGstRequired);
    if (snap.invoiceType === 'B2B' || snap.invoiceType === 'B2C') {
      invoiceTypeChosenRef.current = true;
      setInvoiceType(snap.invoiceType);
    }
    if (snap.bankDetails && typeof snap.bankDetails === 'object')
      setBankDetails({ ...defaultBankDetails, ...snap.bankDetails });
    if (typeof snap.showBankDetails === 'boolean') setShowBankDetails(snap.showBankDetails);
    if (typeof snap.showComputerGeneratedText === 'boolean')
      setShowComputerGeneratedText(snap.showComputerGeneratedText);
    if (typeof snap.showFooterText === 'boolean') setShowFooterText(snap.showFooterText);
    if (typeof snap.showDigitallySignedText === 'boolean')
      setShowDigitallySignedText(snap.showDigitallySignedText);
    if (snap.sealVariant === 'sign' || snap.sealVariant === 'stamp') setSealVariant(snap.sealVariant);
    if (typeof snap.useDSC === 'boolean') setUseDSC(snap.useDSC);
    if (typeof snap.dscAuthorizedSignatory === 'string')
      setDscAuthorizedSignatory(snap.dscAuthorizedSignatory);
    if (typeof snap.dscNameDesignation === 'string') setDscNameDesignation(snap.dscNameDesignation);
    if (typeof snap.dscCompanyName === 'string') setDscCompanyName(snap.dscCompanyName);
    if (typeof snap.dscBoxWidth === 'number') setDscBoxWidth(snap.dscBoxWidth);
    if (typeof snap.dscBoxHeight === 'number') setDscBoxHeight(snap.dscBoxHeight);
    if (typeof snap.poNumber === 'string') setPONumber(snap.poNumber);
    if (typeof snap.showPONumber === 'boolean') setShowPONumber(snap.showPONumber);
    if (typeof snap.poNumberRequired === 'boolean') setPONumberRequired(snap.poNumberRequired);
    if (typeof snap.paymentDueDate === 'string') setPaymentDueDate(snap.paymentDueDate);
    if (isDocumentPaymentStatus(snap.paymentStatus)) setPaymentStatus(snap.paymentStatus);
    if (typeof snap.amountReceived === 'number') setAmountReceived(snap.amountReceived);
    if (snap.deliveryAddress && typeof snap.deliveryAddress === 'object')
      setDeliveryAddress((prev) => ({ ...prev, ...snap.deliveryAddress }));
    if (typeof snap.showDeliveryAddress === 'boolean')
      setShowDeliveryAddress(snap.showDeliveryAddress);
    if (snap.addressChoice === 'secondary') {
      setAddressChoice('secondary');
    } else if (snap.addressChoice === 'primary' || snap.addressChoice === 'omit') {
      setAddressChoice('primary');
    }
    if (snap.editableCustomer && typeof snap.editableCustomer === 'object') {
      markAddressEdited();
      setEditableCustomer((prev) => mergeEditableCustomer(prev, snap.editableCustomer));
    }
  };

  useEffect(() => {
    if (!editInvoiceId || !initialEditSnapshot) return;
    billNumberEditedRef.current = true;
    applyDraftSnapshot(initialEditSnapshot);
    if (initialCompanyInfo) setCompany(initialCompanyInfo);
  }, [editInvoiceId, initialEditSnapshot, initialCompanyInfo]);

  const buildDraftLabel = (snap: ReturnType<typeof getDraftSnapshot>) => {
    const num = snap.billNumber || 'Draft';
    const who = snap.editableCustomer?.name || 'Customer';
    return `${num} — ${who}`;
  };

  return (
    <div
      className={
        embedded
          ? editInvoiceId
            ? 'w-full space-y-3'
            : 'max-w-4xl mx-auto space-y-4'
          : 'max-w-4xl mx-auto p-3 sm:p-4 md:p-6 space-y-3 sm:space-y-4 md:space-y-6'
      }
    >
      <DocumentGeneratorPageHeader
        title={
          readOnly
            ? 'View Tax Invoice'
            : editInvoiceId
              ? 'Edit Tax Invoice'
              : 'Generate Tax Invoice'
        }
        description={
          readOnly
            ? 'Review saved invoice details — use Generate for print preview or Download for PDF.'
            : editInvoiceId
              ? 'Update GST invoice details, then save changes or export as PDF.'
              : 'GST invoice with line items and summary — preview, save to database, or export as PDF.'
        }
        accent="blue"
        embedded={embedded}
        embeddedCompact={embedded && !!editInvoiceId && !readOnly}
        actions={
          <DocumentGeneratorActionBar
            primaryCols={readOnly ? 2 : 3}
            compact={embedded && !!editInvoiceId && !readOnly}
            draft={
              readOnly || editInvoiceId ? undefined : (
                <DraftToolbar
                  kind="tax_invoice"
                  documentNoun="tax invoice"
                  getSnapshot={getDraftSnapshot}
                  onLoad={applyDraftSnapshot}
                  buildLabel={buildDraftLabel}
                  stretch
                />
              )
            }
            primary={
              readOnly ? (
                <div className="col-span-full w-full">
                  <span className="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Review &amp; export
                  </span>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <Button onClick={handlePreview} variant="outline" className={documentOutlineBtnClass}>
                      <Eye className="w-4 h-4 shrink-0" />
                      <span className="truncate">Preview</span>
                    </Button>
                    <Button onClick={() => handlePrint('print')} className={documentGenerateBtnClass}>
                      <Printer className="w-4 h-4 shrink-0" />
                      <span className="truncate">Generate</span>
                    </Button>
                    <Button onClick={() => handlePrint('pdf')} variant="outline" className={documentOutlineBtnClass}>
                      <Download className="w-4 h-4 shrink-0" />
                      <span className="truncate">Download</span>
                    </Button>
                    <Button onClick={handleEmailCustomer} variant="outline" className={documentOutlineBtnClass}>
                      <Share2 className="w-4 h-4 shrink-0" />
                      <span className="truncate">Send PDF</span>
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="col-span-full w-full space-y-3">
                  <div>
                    <span className="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Review &amp; save
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      <Button onClick={handlePreview} variant="outline" className={documentOutlineBtnClass}>
                        <Eye className="w-4 h-4 shrink-0" />
                        <span className="truncate">Preview</span>
                      </Button>
                      <Button
                        onClick={handleSaveToDatabase}
                        className={documentSaveBtnClass}
                        disabled={!billNumber.trim() || isSaving || (!customer && !editInvoiceId)}
                      >
                        <Save className="w-4 h-4 shrink-0" />
                        <span className="truncate">
                          {isSaving ? 'Saving...' : editInvoiceId ? 'Update invoice' : 'Save to DB'}
                        </span>
                      </Button>
                    </div>
                  </div>
                  <div>
                    <span className="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      Export
                    </span>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <Button onClick={() => handlePrint('print')} className={documentGenerateBtnClass}>
                        <Printer className="w-4 h-4 shrink-0" />
                        <span className="truncate">Generate</span>
                      </Button>
                      <Button onClick={() => handlePrint('pdf')} variant="outline" className={documentOutlineBtnClass}>
                        <Download className="w-4 h-4 shrink-0" />
                        <span className="truncate">Download</span>
                      </Button>
                      <Button onClick={handleEmailCustomer} variant="outline" className={documentOutlineBtnClass}>
                        <Share2 className="w-4 h-4 shrink-0" />
                        <span className="truncate">Send PDF</span>
                      </Button>
                    </div>
                  </div>
                </div>
              )
            }
          />
        }
      />

      {!readOnly ? (
        <AiDocumentDraftAssistant
          kind="tax_invoice"
          documentNoun="tax invoice"
          getSnapshot={getDraftSnapshot}
          onApply={applyDraftSnapshot}
          initialInstruction={initialAiInstruction}
        />
      ) : null}

      <fieldset disabled={readOnly} className="min-w-0 border-0 p-0 m-0 disabled:opacity-100">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 sm:gap-4 md:gap-6">
        {/* Invoice Information */}
        <Card>
          <CardHeader>
            <CardTitle className={documentSectionTitleClass}>Tax Invoice Information</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 sm:space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
              <div>
                <Label htmlFor="invoiceType">Invoice Type <span className="text-red-500">*</span></Label>
                <Select
                  value={invoiceType}
                  onValueChange={(value: 'B2B' | 'B2C') => {
                    invoiceTypeChosenRef.current = true;
                    setInvoiceType(value);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select invoice type" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="B2B">B2B (Business to Business)</SelectItem>
                    <SelectItem value="B2C">B2C (Business to Consumer)</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-gray-500 mt-1">
                  {invoiceType === 'B2B' ? 'Customer GSTIN is mandatory for B2B' : 'Customer GSTIN is optional for B2C'}
                </p>
              </div>
              <div>
                <Label htmlFor="billNumber">Invoice Number</Label>
                <Input
                  id="billNumber"
                  value={billNumber}
                  onChange={(e) => {
                    billNumberEditedRef.current = true;
                    setBillNumber(e.target.value);
                  }}
                  placeholder="INV-001"
                  className="font-mono font-semibold"
                />
                <p className="text-xs text-gray-500 mt-1">Auto-generated sequential number</p>
              </div>
              <div>
                <Label htmlFor="billDate">Invoice Date</Label>
                <DatePicker
                    value={billDate}
                    onChange={(v) => v && setBillDate(v)}
                    placeholder="Pick date"
                    className="mt-1"
                  />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="placeOfSupplySelect">Place of Supply (India)</Label>
                <Select
                  value={placeOfSupplyCode || undefined}
                  onValueChange={handlePlaceOfSupplySelect}
                >
                  <SelectTrigger id="placeOfSupplySelect">
                    <SelectValue placeholder="Select state / UT" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {INDIAN_GST_STATES.map(({ code, name }) => (
                      <SelectItem key={code} value={code}>
                        {code} — {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-gray-500 mt-1">
                  Supplier: {company.state} ({companyStateCode}).{' '}
                  {placeOfSupplyCode
                    ? isIntraState
                      ? 'Intra-state — CGST + SGST'
                      : 'Inter-state — IGST'
                    : 'Select the place of supply.'}
                  {editableCustomer.gst
                    ? ' · State selected from customer GSTIN.'
                    : ''}
                </p>
              </div>
              <div>
                <Label htmlFor="placeOfSupplyCode">State Code</Label>
                <Input
                  id="placeOfSupplyCode"
                  value={placeOfSupplyCode}
                  onChange={(e) => handlePlaceOfSupplyCodeChange(e.target.value)}
                  placeholder="e.g. 27"
                  inputMode="numeric"
                  maxLength={2}
                />
              </div>
              <div>
                <Label htmlFor="placeOfSupply">State Name</Label>
                <Input
                  id="placeOfSupply"
                  value={placeOfSupply}
                  onChange={(e) => setPlaceOfSupply(e.target.value)}
                  placeholder="State name"
                />
                <p className="text-xs text-gray-500 mt-1">Editable after auto-fill from code or GSTIN.</p>
              </div>
              <div className="flex items-center space-x-2 pt-6">
                <input
                  type="checkbox"
                  id="reverseCharge"
                  checked={reverseCharge}
                  onChange={(e) => setReverseCharge(e.target.checked)}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                />
                <Label htmlFor="reverseCharge" className="text-sm font-medium cursor-pointer">
                  Reverse Charge Applicable
                </Label>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
              <div>
                <Label htmlFor="eWayBillNo">E-Way Bill No. (Optional)</Label>
                <Input
                  id="eWayBillNo"
                  value={eWayBillNo}
                  onChange={(e) => setEWayBillNo(e.target.value)}
                  placeholder="Enter E-Way Bill number"
                />
              </div>
              <div>
                <Label htmlFor="vehicleNo">Vehicle No. (Optional)</Label>
                <Input
                  id="vehicleNo"
                  value={vehicleNo}
                  onChange={(e) => setVehicleNo(e.target.value)}
                  placeholder="Enter vehicle number"
                />
              </div>
            </div>
            <div className="flex items-center space-x-2 pt-2">
              <input
                type="checkbox"
                id="roundOff"
                checked={roundOff}
                onChange={(e) => setRoundOff(e.target.checked)}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
              />
              <Label htmlFor="roundOff" className="text-sm font-medium cursor-pointer">
                Round Off Total Amount
              </Label>
            </div>
            
            {/* PO Number Section */}
            <div className="border-t pt-4 mt-4">
              <div className="flex items-center space-x-2 mb-3 flex-wrap">
                <input
                  type="checkbox"
                  id="showPONumber"
                  checked={showPONumber}
                  onChange={(e) => {
                    setShowPONumber(e.target.checked);
                    if (!e.target.checked) {
                      setPONumber('');
                      setPONumberRequired(false);
                    }
                  }}
                  className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                />
                <Label htmlFor="showPONumber" className="text-sm font-medium cursor-pointer">
                  Add PO Number / Work Order Number
                </Label>
                {showPONumber && (
                  <>
                    <input
                      type="checkbox"
                      id="poNumberRequired"
                      checked={poNumberRequired}
                      onChange={(e) => setPONumberRequired(e.target.checked)}
                      className="w-4 h-4 text-red-600 border-gray-300 rounded focus:ring-red-500 ml-4"
                    />
                    <Label htmlFor="poNumberRequired" className="text-xs text-red-600 cursor-pointer">
                      Required (for government entities)
                    </Label>
                  </>
                )}
              </div>
              {showPONumber && (
                <div>
                  <Label htmlFor="poNumber">
                    PO Number / Work Order Number {poNumberRequired && <span className="text-red-500">*</span>}
                  </Label>
                  <Input
                    id="poNumber"
                    value={poNumber}
                    onChange={(e) => setPONumber(e.target.value)}
                    placeholder="Enter PO Number or Work Order Number"
                    required={poNumberRequired}
                    className={poNumberRequired && !poNumber ? 'border-red-500' : ''}
                  />
                  <p className="text-xs text-gray-500 mt-1">
                    {poNumberRequired ? 'Mandatory for government entities' : 'Optional - for reference'}
                  </p>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <DocumentPaymentStatusCard
          title="Payment on invoice"
          description="Printed on the tax invoice PDF with a payment acknowledgement (paid, partial, or pending)."
          paymentStatus={paymentStatus}
          onPaymentStatusChange={setPaymentStatus}
          amountReceived={amountReceived}
          onAmountReceivedChange={setAmountReceived}
          totalAmount={totalAmount}
        >
          {(paymentStatus === 'PENDING' || paymentStatus === 'PARTIAL') && (
            <div>
              <Label htmlFor="paymentDueDate">Payment due date</Label>
              <DatePicker
                value={paymentDueDate}
                onChange={(v) => setPaymentDueDate(v ?? '')}
                placeholder="Pick due date"
                className="mt-1"
              />
              <p className="text-xs text-gray-600 mt-1">
                Required. Auto-filled from the job’s pending payment date when available.
              </p>
            </div>
          )}
        </DocumentPaymentStatusCard>

        {/* Customer Information */}
        <Card>
          <CardHeader>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <CardTitle>Customer Information</CardTitle>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsEditingCustomer(!isEditingCustomer)}
                className="w-full sm:w-auto"
              >
                <Edit className="w-4 h-4 mr-2" />
                {isEditingCustomer ? 'View' : 'Edit'}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3 sm:space-y-4">
            {!editInvoiceId ? (
              <DocumentAddressSelector
                customer={customer}
                value={addressChoice}
                onChange={(choice, address) => {
                  const next = selectSite(choice, address);
                  setEditableCustomer((prev) => ({ ...prev, address: next }));
                }}
                label="Billing address"
              />
            ) : null}
            {isEditingCustomer ? (
              <div className="space-y-3 sm:space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  <div>
                    <Label htmlFor="customer-name">Customer Name</Label>
                    <Input
                      id="customer-name"
                      value={editableCustomer.name}
                      onChange={(e) => setEditableCustomer(prev => ({ ...prev, name: e.target.value }))}
                      placeholder="Enter customer name"
                    />
                  </div>
                  <div>
                    <Label htmlFor="customer-phone">Phone</Label>
                    <Input
                      id="customer-phone"
                      value={editableCustomer.phone}
                      onChange={(e) => setEditableCustomer(prev => ({ ...prev, phone: e.target.value }))}
                      placeholder="Enter phone number"
                    />
                  </div>
                  <div>
                    <Label htmlFor="customer-email">Email (Optional)</Label>
                    <Input
                      id="customer-email"
                      type="email"
                      value={editableCustomer.email}
                      onChange={(e) => setEditableCustomer(prev => ({ ...prev, email: e.target.value }))}
                      placeholder="Enter email address"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <Label htmlFor="customer-gst">
                      Customer GSTIN {invoiceType === 'B2B' ? <span className="text-red-500">*</span> : '(Optional)'}
                    </Label>
                    <Input
                      id="customer-gst"
                      value={editableCustomer.gst}
                      onChange={(e) => {
                        skipGstPlaceOfSupplyAutoRef.current = false;
                        setEditableCustomer((prev) => ({
                          ...prev,
                          gst: normalizeCustomerGstNumber(e.target.value),
                        }));
                      }}
                      placeholder={invoiceType === 'B2B' ? 'Enter GSTIN (Required for B2B)' : 'Enter GSTIN (Optional)'}
                      required={invoiceType === 'B2B'}
                      maxLength={15}
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      className={invoiceType === 'B2B' && !editableCustomer.gst ? 'border-red-500' : ''}
                    />
                    {editableCustomer.gst ? (
                      <p className="text-xs text-muted-foreground mt-1">
                        State code auto-fills from GSTIN (first 2 digits).
                      </p>
                    ) : null}
                    {invoiceType === 'B2B' && (
                      <p className="text-xs text-red-500 mt-1">Customer GSTIN is mandatory for B2B invoices</p>
                    )}
                  </div>
                </div>
                <div className="space-y-3">
                    <Label className="text-sm font-medium">Address</Label>
                    <p className="text-xs text-muted-foreground">
                      Change or clear any field for this invoice only. It does not update the
                      customer record.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <Label htmlFor="address-street">Street</Label>
                      <Input
                        id="address-street"
                        value={editAddress.street}
                        onChange={(e) => patchInvoiceAddress('street', e.target.value)}
                        placeholder="Enter street address"
                      />
                    </div>
                    <div>
                      <Label htmlFor="address-area">Area</Label>
                      <Input
                        id="address-area"
                        value={editAddress.area}
                        onChange={(e) => patchInvoiceAddress('area', e.target.value)}
                        placeholder="Enter area"
                      />
                    </div>
                    <div>
                      <Label htmlFor="address-city">City</Label>
                      <Input
                        id="address-city"
                        value={editAddress.city}
                        onChange={(e) => patchInvoiceAddress('city', e.target.value)}
                        placeholder="Enter city"
                      />
                    </div>
                    <div>
                      <Label htmlFor="address-state">State</Label>
                      <Input
                        id="address-state"
                        value={editAddress.state}
                        onChange={(e) => patchInvoiceAddress('state', e.target.value)}
                        placeholder="Enter state"
                      />
                    </div>
                    <div>
                      <Label htmlFor="address-pincode">Pincode</Label>
                      <Input
                        id="address-pincode"
                        value={editAddress.pincode}
                        onChange={(e) => patchInvoiceAddress('pincode', e.target.value)}
                        placeholder="Enter pincode"
                      />
                    </div>
                  </div>
                </div>
              </div>
            ) : (
            <div className="space-y-2">
                <div className="font-semibold text-lg">{editableCustomer.name}</div>
              <div className="text-sm text-gray-600">
                  {(editAddress.street || editAddress.area) && (
                    <div>{editAddress.street || ''}, {editAddress.area || ''}</div>
                  )}
                  {(editAddress.city || editAddress.state || editAddress.pincode) && (
                    <div>{editAddress.city || ''}, {editAddress.state || ''} - {editAddress.pincode || ''}</div>
                  )}
                  {editableCustomer.phone && <div>Phone: {editableCustomer.phone}</div>}
                  {editableCustomer.email && <div>Email: {editableCustomer.email}</div>}
                  {editableCustomer.gst && <div>GST: {editableCustomer.gst}</div>}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Invoice Items */}
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-3 sm:gap-4">
            <CardTitle className="text-lg sm:text-xl">Invoice Items</CardTitle>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 sm:gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <Label htmlFor="serviceCharge" className="text-sm font-medium whitespace-nowrap">Service Charge:</Label>
                <Input
                  id="serviceCharge"
                  type="number"
                  value={displayEditableNumber(serviceCharge)}
                  onChange={(e) => setServiceCharge(parseEditableNumberInput(e.target.value))}
                  min="0"
                  step="0.01"
                  className="w-full sm:w-24"
                  placeholder="0"
                />
              </div>
              <Button onClick={addItem} size="sm" className="w-full sm:w-auto">
                <Plus className="w-4 h-4 mr-2" />
                Add Item
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 sm:space-y-4">
          <div className="space-y-3 sm:space-y-4">
            {items.map((item, index) => (
              <div key={item.id} className="space-y-3 sm:space-y-4 p-3 sm:p-4 border rounded-lg">
                {/* Mobile-first grid layout */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4">
                  <div className="sm:col-span-2 lg:col-span-2">
                    <Label>Description</Label>
                    <InventoryItemSearchField
                      value={item.description}
                      onChange={(v) => updateItem(item.id, 'description', v)}
                      placeholder="Item description or search inventory…"
                    />
                  </div>
                  <div>
                    <Label>HSN/SAC</Label>
                    <Input
                      value={(item as any).hsnCode || ''}
                      onChange={(e) => updateItem(item.id, 'hsnCode' as any, e.target.value)}
                      placeholder="8421"
                    />
                  </div>
                  <div>
                    <Label>Qty</Label>
                    <Input
                      type="number"
                      value={displayEditableNumber(item.quantity)}
                      onChange={(e) => updateItem(item.id, 'quantity', parseEditableNumberInput(e.target.value))}
                      min="0"
                      step="0.01"
                      inputMode="decimal"
                    />
                  </div>
                  <div>
                    <Label>Unit Price</Label>
                    <Input
                      type="number"
                      value={displayEditableNumber(item.unitPrice)}
                      onChange={(e) => updateItem(item.id, 'unitPrice', parseEditableNumberInput(e.target.value))}
                      min="0"
                      step="0.01"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4">
                  <div className="sm:col-span-1">
                    <Label>GST Rate (%)</Label>
                    <Select
                      value={item.taxRate.toString()}
                      onValueChange={(value) => updateItem(item.id, 'taxRate', parseFloat(value) || 0)}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="GST %" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="0">0%</SelectItem>
                        <SelectItem value="5">5%</SelectItem>
                        <SelectItem value="12">12%</SelectItem>
                        <SelectItem value="18">18%</SelectItem>
                        <SelectItem value="28">28%</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="sm:col-span-1 lg:col-span-4 flex items-end justify-end">
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => removeItem(item.id)}
                      disabled={items.length === 1}
                      className="h-10"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
                
                {/* Item totals - mobile friendly */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 pt-2 border-t">
                  <div className="text-sm">
                    <span className="text-gray-500">Base Amount: </span>
                    <span className="font-semibold">₹{(num(item.quantity) * num(item.unitPrice)).toLocaleString()}</span>
                  </div>
                  {(item as any).discount > 0 && (
                    <div className="text-sm">
                      <span className="text-gray-500">Discount: </span>
                      <span className="font-semibold text-red-600">-₹{((item as any).discount || 0).toLocaleString()}</span>
                    </div>
                  )}
                  <div className="text-sm">
                    <span className="text-gray-500">Taxable: </span>
                    <span className="font-semibold">₹{((num(item.quantity) * num(item.unitPrice)) - ((item as any).discount || 0)).toLocaleString()}</span>
                  </div>
                  <div className="text-sm">
                    <span className="text-gray-500">GST ({item.taxRate}%): </span>
                    <span className="font-semibold">₹{item.taxAmount.toLocaleString()}</span>
                  </div>
                  <div className="text-sm sm:col-span-4">
                    <span className="text-gray-500">Total: </span>
                    <span className="font-semibold text-lg">₹{item.total.toLocaleString()}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* GST Summary by Rate */}
      {Object.keys(gstBreakup).length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg sm:text-xl">GST Summary</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {Object.entries(gstBreakup).map(([rate, data]) => (
                <div key={rate} className="flex justify-between text-sm border-b pb-2">
                  <span>GST @ {rate}%</span>
                  <div className="text-right">
                    <div>Taxable: ₹{data.taxableAmount.toLocaleString()}</div>
                    <div>Tax: ₹{data.taxAmount.toLocaleString()}</div>
                    {isIntraState ? (
                      <div className="text-xs text-gray-600">
                        CGST: ₹{(data.taxAmount / 2).toLocaleString()} | SGST: ₹{(data.taxAmount / 2).toLocaleString()}
                      </div>
                    ) : (
                      <div className="text-xs text-gray-600">IGST: ₹{data.taxAmount.toLocaleString()}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Invoice Summary */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg sm:text-xl">Invoice Summary</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 sm:space-y-4">
          <div className="space-y-3 sm:space-y-4">
            <div className="flex justify-between text-lg">
              <span>Subtotal (Base Amount):</span>
              <span>₹{(items.reduce((sum, item) => sum + (num(item.quantity) * num(item.unitPrice)), 0)).toLocaleString()}</span>
            </div>
            {totalDiscount > 0 && (
              <div className="flex justify-between text-lg text-red-600">
                <span>Total Discount:</span>
                <span>-₹{totalDiscount.toLocaleString()}</span>
              </div>
            )}
            <div className="flex justify-between text-lg font-semibold border-t pt-2">
              <span>Taxable Value (After Discount):</span>
              <span>₹{subtotal.toLocaleString()}</span>
            </div>
            {isIntraState ? (
              <>
                <div className="flex justify-between text-lg">
                  <span>CGST:</span>
                  <span>₹{taxSplit.cgst.toLocaleString()}</span>
                </div>
                <div className="flex justify-between text-lg">
                  <span>SGST:</span>
                  <span>₹{taxSplit.sgst.toLocaleString()}</span>
                </div>
              </>
            ) : (
              <div className="flex justify-between text-lg">
                <span>IGST:</span>
                <span>₹{taxSplit.igst.toLocaleString()}</span>
              </div>
            )}
            <div className="flex justify-between text-lg font-semibold border-t pt-2">
              <span>Total GST:</span>
              <span>₹{totalTax.toLocaleString()}</span>
            </div>
            {num(serviceCharge) > 0 && (
              <div className="flex justify-between text-lg">
                <span>Service Charge:</span>
                <span>₹{num(serviceCharge).toLocaleString()}</span>
              </div>
            )}
            {roundOff && finalRoundOff !== 0 && (
              <div className="flex justify-between text-sm text-gray-600">
                <span>Round Off:</span>
                <span>₹{finalRoundOff.toLocaleString()}</span>
              </div>
            )}
            <div className="flex justify-between text-xl font-bold border-t pt-4">
              <span>Grand Total:</span>
              <span>₹{totalAmount.toLocaleString()}</span>
            </div>
            <div className="flex justify-between text-sm sm:text-base pt-1">
              <span>Payment:</span>
              <span className={documentPaymentSummaryClass(resolvedPayment.status)}>
                {documentPaymentSummaryLabel(resolvedPayment)}
              </span>
            </div>
            <div className="text-xs text-gray-500 mt-2">
              Amount in Words: {numberToWords(totalAmount)}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Additional Information */}
      <Card className="border-blue-200 bg-blue-50/30">
        <CardHeader>
          <CardTitle className="text-lg sm:text-xl text-blue-800">Additional Information</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            {/* Notes Section */}
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-blue-800">{notesHeading}</h3>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setIsEditingNotes(!isEditingNotes)}
                  className="w-full sm:w-auto border-blue-300 text-blue-700 hover:bg-blue-50"
                >
                  <Edit className="w-4 h-4 mr-2" />
                  {isEditingNotes ? 'View' : 'Edit'}
                </Button>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:justify-between">
                <Label htmlFor="notesHeading-taxinvoice" className="text-sm font-medium text-blue-800 sm:w-60">
                  Additional info heading
                </Label>
                <Input
                  id="notesHeading-taxinvoice"
                  value={notesHeading}
                  onChange={(e) => setNotesHeading(e.target.value)}
                  placeholder="e.g. Warranty Notes"
                  className="w-full sm:w-72"
                />
              </div>
              
              {isEditingNotes ? (
                <div className="space-y-4">
                  <div className="text-sm text-blue-600">
                    Same formatting as Custom Document (Bold, headings, lists, tables, alignment, links).
                  </div>
                  <div className="flex flex-col gap-2">
                    <RichTextEditor
                      value={newNote}
                      onChange={setNewNote}
                      placeholder="Enter additional information…"
                      minHeight={140}
                    />
                    <div className="flex flex-col sm:flex-row gap-2">
                      {editingNoteIndex !== null ? (
                        <>
                          <Button onClick={updateNote} size="sm" className="bg-green-600 hover:bg-green-700 w-full sm:w-auto">
                            <Edit className="w-4 h-4 mr-1" />
                            Update
                          </Button>
                          <Button onClick={cancelEdit} variant="outline" size="sm" className="w-full sm:w-auto">
                            <X className="w-4 h-4 mr-1" />
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <Button
                          onClick={addNote}
                          size="sm"
                          className="bg-blue-600 hover:bg-blue-700 w-full sm:w-auto"
                          disabled={!stripHtmlToText(newNote)}
                        >
                          <Plus className="w-4 h-4 mr-1" />
                          Add Note
                        </Button>
                      )}
                    </div>
                  </div>
                  {notes.length > 0 && (
                    <div className="space-y-2">
                      <Label className="text-sm font-medium text-blue-700">Current Notes:</Label>
                      {notes.map((note, index) => (
                        <div key={`note-${index}`} className="flex items-start gap-2 p-3 bg-white border border-blue-200 rounded-lg">
                          <div
                            className="flex-1 text-sm text-gray-700 break-words prose prose-sm max-w-none [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5"
                            dangerouslySetInnerHTML={{ __html: sanitizeHTML(note, true) }}
                          />
                          <div className="flex gap-1 flex-shrink-0">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => editNote(index)}
                              className="h-8 w-8 p-0 text-blue-600 hover:text-blue-700 hover:bg-blue-50"
                            >
                              <Edit className="w-3 h-3" />
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => removeNote(index)}
                              className="h-8 w-8 p-0 text-red-600 hover:text-red-700 hover:bg-red-50"
                            >
                              <X className="w-3 h-3" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="text-sm text-blue-600">
                    Current notes:
                  </div>
                  <div className="space-y-2">
                    {notesList.map((note, index) => (
                      <div key={`note-${index}-${note.slice(0, 10)}`} className="flex items-start gap-3 p-3 bg-blue-50 rounded-lg">
                        <div
                          className="flex-1 text-sm break-words prose prose-sm max-w-none [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5"
                          dangerouslySetInnerHTML={{ __html: sanitizeHTML(note, true) }}
                        />
                      </div>
                    ))}
                    {notesList.length === 0 && (
                      <div className="text-center text-gray-500 py-4">
                        No notes added yet.
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Bank Details Section */}
            <Card>
              <CardHeader>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-2">
                  <CardTitle>Bank Details</CardTitle>
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="showBankDetails"
                      checked={showBankDetails}
                      onCheckedChange={(checked) => setShowBankDetails(checked === true)}
                    />
                    <Label
                      htmlFor="showBankDetails"
                      className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer"
                    >
                      Show Bank Details in Invoice
                    </Label>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3 sm:space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  <div>
                    <Label htmlFor="bankName">Bank Name</Label>
                    <Input
                      id="bankName"
                      value={bankDetails.bankName}
                      onChange={(e) => setBankDetails(prev => ({ ...prev, bankName: e.target.value }))}
                      placeholder="Bank Name"
                    />
                  </div>
                  <div>
                    <Label htmlFor="accountNumber">Account Number</Label>
                    <Input
                      id="accountNumber"
                      value={bankDetails.accountNumber}
                      onChange={(e) => setBankDetails(prev => ({ ...prev, accountNumber: e.target.value }))}
                      placeholder="Account Number"
                    />
                  </div>
                  <div>
                    <Label htmlFor="ifscCode">IFSC Code</Label>
                    <Input
                      id="ifscCode"
                      value={bankDetails.ifscCode}
                      onChange={(e) => setBankDetails(prev => ({ ...prev, ifscCode: e.target.value }))}
                      placeholder="IFSC Code"
                    />
                  </div>
                  <div>
                    <Label htmlFor="branchName">Branch Name</Label>
                    <Input
                      id="branchName"
                      value={bankDetails.branchName}
                      onChange={(e) => setBankDetails(prev => ({ ...prev, branchName: e.target.value }))}
                      placeholder="Branch Name"
                    />
                  </div>
                  <div>
                    <Label htmlFor="accountType">Account Type</Label>
                    <Input
                      id="accountType"
                      value={bankDetails.accountType || ''}
                      onChange={(e) => setBankDetails(prev => ({ ...prev, accountType: e.target.value }))}
                      placeholder="Current Account"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <Label htmlFor="accountHolderName">Account Holder Name</Label>
                    <Input
                      id="accountHolderName"
                      value={bankDetails.accountHolderName}
                      onChange={(e) => setBankDetails(prev => ({ ...prev, accountHolderName: e.target.value }))}
                      placeholder="Account Holder Name"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <Label htmlFor="upiId">UPI ID (Optional)</Label>
                    <Input
                      id="upiId"
                      value={bankDetails.upiId || ''}
                      onChange={(e) => setBankDetails(prev => ({ ...prev, upiId: e.target.value }))}
                      placeholder="example@okhdfcbank"
                    />
                  </div>
                </div>
                <div>
                  <Label htmlFor="bankNote">Payment Note (Optional)</Label>
                  <Textarea
                    id="bankNote"
                    value={bankDetails.note || ''}
                    onChange={(e) => setBankDetails(prev => ({ ...prev, note: e.target.value }))}
                    placeholder="Share payment confirmation once the transfer is complete..."
                    rows={3}
                  />
                </div>
                <p className="text-xs text-gray-500">
                  Bank details will appear above Terms & Conditions in the invoice PDF when enabled.
                </p>
              </CardContent>
            </Card>

            {/* Document Options */}
            <Card>
              <CardHeader>
                <CardTitle>Document Options</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {!useDSC ? (
                  <div>
                    <Label htmlFor="taxInvoiceSealVariant">Authorized signatory image</Label>
                    <Select
                      value={sealVariant}
                      onValueChange={(v: 'sign' | 'stamp') => setSealVariant(v)}
                    >
                      <SelectTrigger id="taxInvoiceSealVariant" className="mt-1">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="sign">{getDocumentSealVariantLabel('sign')}</SelectItem>
                        <SelectItem value="stamp">{getDocumentSealVariantLabel('stamp')}</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-gray-500 mt-2">
                      PDF uses{' '}
                      {resolveBrandSealSrc(
                        resolveDocumentBrandFromData({ company }),
                        sealVariant
                      ).replace(/^\//, '')}
                      .
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-gray-500">
                    Seal image is hidden when Digital Signature Certificate (DSC) is enabled.
                  </p>
                )}
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="showComputerGeneratedText"
                    checked={showComputerGeneratedText}
                    onCheckedChange={(checked) => setShowComputerGeneratedText(checked === true)}
                  />
                  <Label
                    htmlFor="showComputerGeneratedText"
                    className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer"
                  >
                    Show "This is a Computer Generated Invoice. No signature is required. This invoice is valid and legally binding."
                  </Label>
                </div>
                <p className="text-xs text-gray-500 ml-6">
                  {showComputerGeneratedText 
                    ? "The computer generated text will be displayed in the invoice"
                    : "The computer generated text will be hidden"}
                </p>
                
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="showFooterText"
                    checked={showFooterText}
                    onCheckedChange={(checked) => setShowFooterText(checked === true)}
                  />
                  <Label
                    htmlFor="showFooterText"
                    className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer"
                  >
                    Show Footer Text ("Thank you for choosing Hydrogenro!" and contact information)
                  </Label>
                </div>
                <p className="text-xs text-gray-500 ml-6">
                  {showFooterText 
                    ? "The footer text will be displayed at the bottom of the invoice"
                    : "The footer text will be hidden"}
                </p>
                
                <div className="flex items-center space-x-2 mt-4">
                  <Checkbox
                    id="showDigitallySignedText"
                    checked={showDigitallySignedText}
                    onCheckedChange={(checked) => setShowDigitallySignedText(checked === true)}
                  />
                  <Label
                    htmlFor="showDigitallySignedText"
                    className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer"
                  >
                    Show "Digitally Signed Invoice" disclaimer at bottom
                  </Label>
                </div>
                <p className="text-xs text-gray-500 ml-6">
                  {showDigitallySignedText 
                    ? "The digitally signed invoice disclaimer will be displayed at the bottom"
                    : "The digitally signed invoice disclaimer will be hidden"}
                </p>
                
                <div className="mt-4 pt-4 border-t">
                  <Label htmlFor="signatureDate" className="text-sm font-medium mb-2 block">
                    Signature Date (Below Seal)
                  </Label>
                  <DatePicker
                    value={signatureDate}
                    onChange={(v) => v && setSignatureDate(v)}
                    placeholder="Pick date"
                  />
                  <p className="text-xs text-gray-500 mt-2">
                    This date will appear below the seal/signature. Defaults to invoice date but can be customized.
                  </p>
                </div>
              </CardContent>
            </Card>

            {/* DSC (Digital Signature Certificate) Options */}
            <Card>
              <CardHeader>
                <CardTitle>Digital Signature Certificate (DSC)</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="useDSC"
                    checked={useDSC}
                    onCheckedChange={(checked) => setUseDSC(checked === true)}
                  />
                  <Label
                    htmlFor="useDSC"
                    className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 cursor-pointer"
                  >
                    Use Digital Signature Certificate (DSC)
                  </Label>
                </div>
                <p className="text-xs text-gray-500 ml-6">
                  When enabled, the normal seal will be replaced with DSC signature section on the right side of the page.
                </p>
                
                {useDSC && (
                  <div className="space-y-4 mt-4 pl-6 border-l-2 border-blue-200">
                    <div>
                      <Label htmlFor="dscAuthorizedSignatory" className="text-sm font-medium mb-2 block">
                        Authorized Signatory Text <span className="text-green-600">✔ Yes</span> - Shows who is legally responsible
                      </Label>
                      <Input
                        id="dscAuthorizedSignatory"
                        value={dscAuthorizedSignatory}
                        onChange={(e) => setDscAuthorizedSignatory(e.target.value)}
                        placeholder="e.g., Authorized Signatory"
                      />
                    </div>
                    
                    <div>
                      <Label htmlFor="dscNameDesignation" className="text-sm font-medium mb-2 block">
                        Your Name + Designation <span className="text-green-600">✔ Yes</span> - Must match DSC owner
                      </Label>
                      <Input
                        id="dscNameDesignation"
                        value={dscNameDesignation}
                        onChange={(e) => setDscNameDesignation(e.target.value)}
                        placeholder="e.g., Srujan - Proprietor"
                      />
                    </div>
                    
                    <div>
                      <Label htmlFor="dscCompanyName" className="text-sm font-medium mb-2 block">
                        Company Name <span className="text-green-600">✔ Yes</span> - Vendor identity
                      </Label>
                      <Input
                        id="dscCompanyName"
                        value={dscCompanyName}
                        onChange={(e) => setDscCompanyName(e.target.value)}
                        placeholder="e.g., Hydrogen RO"
                      />
                    </div>
                    
                    <div>
                      <Label htmlFor="dscSignatureDate" className="text-sm font-medium mb-2 block">
                        DSC Signature Date
                      </Label>
                      <DatePicker
                        value={signatureDate}
                        onChange={(v) => v && setSignatureDate(v)}
                        placeholder="Pick date"
                      />
                      <p className="text-xs text-gray-500 mt-2">
                        Date that will appear in the DSC signature section. Defaults to invoice date.
                      </p>
                    </div>
                    
                    <div className="mt-4 space-y-3">
                      <Label className="text-sm font-medium block">
                        DSC Signature Box Size (mm)
                      </Label>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <Label htmlFor="dscBoxWidth" className="text-xs text-gray-600 mb-1 block">
                            Width (mm)
                          </Label>
                          <Input
                            id="dscBoxWidth"
                            type="number"
                            min="70"
                            max="100"
                            step="1"
                            value={dscBoxWidth}
                            onChange={(e) => setDscBoxWidth(Number(e.target.value))}
                            className="w-full"
                          />
                          <p className="text-xs text-gray-500 mt-1">Default: 75mm (Range: 70-100mm)</p>
                        </div>
                        <div>
                          <Label htmlFor="dscBoxHeight" className="text-xs text-gray-600 mb-1 block">
                            Height (mm)
                          </Label>
                          <Input
                            id="dscBoxHeight"
                            type="number"
                            min="20"
                            max="35"
                            step="0.5"
                            value={dscBoxHeight}
                            onChange={(e) => setDscBoxHeight(Number(e.target.value))}
                            className="w-full"
                          />
                          <p className="text-xs text-gray-500 mt-1">Default: 22.5mm (Range: 20-35mm)</p>
                        </div>
                      </div>
                    </div>
                    
                    <div className="mt-4 p-4 bg-gray-50 rounded-lg border border-gray-200">
                      <p className="text-xs text-gray-600 mb-2">
                        <strong>Note:</strong> A placeholder box ({dscBoxWidth}mm × {dscBoxHeight}mm) will be created for the DSC signature image. 
                        You can add the actual DSC signature image later using Adobe or other tools.
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Terms & Conditions Section */}
            <div className="space-y-3 sm:space-y-4">
              <h3 className="text-base sm:text-lg font-semibold">Terms & Conditions</h3>
              <DocumentTermsEditor items={termItems} onChange={setTermItems} />
            </div>

            {/* Validity Note Section */}
            <div className="space-y-3 sm:space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-2">
                <h3 className="text-base sm:text-lg font-semibold text-blue-800">Validity Note</h3>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowValidityNote(!showValidityNote)}
                  className={`w-full sm:w-auto ${showValidityNote ? 'border-red-300 text-red-700 hover:bg-red-50' : 'border-green-300 text-green-700 hover:bg-green-50'}`}
                >
                  {showValidityNote ? (
                    <>
                      <X className="w-4 h-4 mr-1" />
                      Remove
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4 mr-1" />
                      Add
                    </>
                  )}
                </Button>
              </div>
              
              {showValidityNote && (
                <div className="space-y-3">
                  <div className="p-4 bg-blue-100 border-2 border-blue-300 rounded-lg">
                    <div className="flex items-start gap-3">
                      <div className="flex-1">
                        <Textarea
                          value={validityNote}
                          onChange={(e) => setValidityNote(e.target.value)}
                          placeholder="Enter validity note..."
                          rows={3}
                          className="w-full bg-transparent border-none p-0 text-blue-900 font-medium resize-none focus:ring-0 focus:border-none"
                        />
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setValidityNote('This tax invoice is valid for 30 days from the date of issue. Prices are subject to change without prior notice.')}
                        className="h-8 w-8 p-0 text-blue-600 hover:text-blue-700 hover:bg-blue-200"
                      >
                        <Edit className="w-3 h-3" />
                      </Button>
                    </div>
                  </div>
                  <div className="text-xs text-blue-600">
                    This note will appear at the top of the terms and conditions section on the tax invoice PDF.
                  </div>
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
      </fieldset>
      <DocumentPreviewDialog
        open={previewOpen}
        onOpenChange={(open) => {
          setPreviewOpen(open);
          if (!open) {
            setPreviewHtml(null);
            setPreviewBill(null);
          }
        }}
        title="Tax Invoice Preview"
        previewTitle={previewBill ? `Tax invoice ${previewBill.billNumber}` : 'Tax invoice preview'}
        previewHtml={previewHtml}
        accent="blue"
        onDownload={() => {
          setPreviewOpen(false);
          runAfterDialogClose(() => void handlePrint('pdf'));
        }}
        onPrint={() => {
          setPreviewOpen(false);
          runAfterDialogClose(() => void handlePrint('print'));
        }}
        onEmail={() => {
          setPreviewOpen(false);
          runAfterDialogClose(() => handleEmailCustomer());
        }}
      />
      <DocumentEmailSendDialog
        open={emailDialogOpen}
        onOpenChange={setEmailDialogOpen}
        kind="invoice"
        bill={emailSendContext?.bill ?? null}
        brand={emailSendContext?.brand ?? null}
        defaultRecipients={emailSendContext?.defaultRecipients ?? []}
        dueDateIso={emailSendContext?.dueDateIso}
      />
    </div>
  );
}

