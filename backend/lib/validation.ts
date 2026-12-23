/**
 * Input validation utilities for ProtoVid API
 */

import { z } from 'zod';
import { TRACKED_EVENT_TYPES } from './analyticsEvents';
import { CHECKOUT_PLANS } from './planCatalog';

// Email validation schema
export const emailSchema = z.string().trim()
  .min(1, 'Email is required')
  .email('Invalid email format')
  .max(254, 'Email too long') // RFC 5321 limit
  .transform(email => email.toLowerCase().trim());

// Legacy field validation.
// The request field is still named "licenseKey" for compatibility, but the
// production value is the user's email address.
export const licenseKeySchema = z.string()
  .min(1, 'Email is required')
  .max(255, 'Email is too long')
  .regex(/^[a-zA-Z0-9@._-]+$/, 'Invalid email format');

// API key validation
export const apiKeySchema = z.string()
  .min(32, 'API key must be at least 32 characters')
  .max(128, 'API key too long')
  .regex(/^[a-zA-Z0-9]+$/, 'API key must contain only alphanumeric characters');

// Event type validation
export const eventTypeSchema = z.enum(TRACKED_EVENT_TYPES);

// Plugin version validation
export const pluginVersionSchema = z.string()
  .regex(/^\d+\.\d+\.\d+$/, 'Invalid version format')
  .max(20, 'Version string too long');

// File size validation (10MB limit)
export const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

export function validateFileSize(size: number): boolean {
  return size > 0 && size <= MAX_FILE_SIZE;
}

// Content type validation for video uploads
export const ALLOWED_CONTENT_TYPES = [
  'video/avi',
  'video/x-msvideo',
  'application/octet-stream' // Some browsers send this for AVI
];

export function validateContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  return ALLOWED_CONTENT_TYPES.includes(contentType.toLowerCase());
}

// Sanitize error messages for client responses
export function sanitizeError(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues.map(e => e.message).join(', ');
  }
  
  if (error instanceof Error) {
    // Don't expose internal error details in production
    if (process.env.NODE_ENV === 'production') {
      return 'An error occurred while processing your request';
    }
    return error.message;
  }
  
  return 'An unexpected error occurred';
}

// Validate and sanitize metadata objects
export const metadataSchema = z.record(
  z.string(),
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null()
  ])
).optional();

// Request validation schemas
export const trackingRequestSchema = z.object({
  email: z.union([emailSchema, z.null()]).optional(),
  eventType: eventTypeSchema,
  pluginVersion: pluginVersionSchema.optional(),
  metadata: metadataSchema
});

export const licenseValidationRequestSchema = z.object({
  licenseKey: licenseKeySchema
});

export const checkoutRequestSchema = z.object({
  email: z.union([emailSchema, z.null()]).optional(),
  plan: z.enum(CHECKOUT_PLANS).optional(),
  anonymousId: z.string().min(1).max(128).optional(),
  offerExperimentId: z.string().min(1).max(64).optional(),
  offerExperimentVariant: z.enum(['pro_first', 'project_pass_first']).optional(),
  primaryOffer: z.enum(['monthly', 'large_export']).optional(),
  pricingPageExperimentId: z.string().min(1).max(64).optional(),
  pricingPageExperimentVariant: z.enum(['control', 'good_better_best', 'studio_self_serve']).optional(),
  attribution: z.object({
    utm_source: z.string().max(100).optional(),
    utm_medium: z.string().max(100).optional(),
    utm_campaign: z.string().max(100).optional(),
    utm_content: z.string().max(100).optional(),
    first_utm_source: z.string().max(100).optional(),
    first_utm_medium: z.string().max(100).optional(),
    first_utm_campaign: z.string().max(100).optional(),
    first_utm_content: z.string().max(100).optional(),
  }).optional(),
});

export const pricingVariantRequestSchema = z.object({
  email: emailSchema.optional(),
  plan: z.enum(CHECKOUT_PLANS).optional(),
  anonymousId: z.string().min(1).max(128).optional(),
});

export const checkoutSessionConfirmationSchema = z.object({
  sessionId: z.string()
    .min(1, 'Checkout session is required')
    .max(255, 'Checkout session is too long')
    .regex(/^cs_(test|live)_[A-Za-z0-9_]+$/, 'Invalid checkout session')
});

// Account-management actions intentionally do not accept an email address.
// A bearer token can only be minted after Stripe confirms a completed payment.
export const billingManagementRequestSchema = z.object({
  managementToken: z.string()
    .trim()
    .min(32, 'Billing management token is required')
    .max(4096, 'Billing management token is too long'),
});

export const exportUserIdSchema = z.string()
  .min(3, 'User id is required')
  .max(254, 'User id is too long')
  .regex(/^[a-zA-Z0-9@._:-]+$/, 'Invalid user id format')
  .transform(userId => userId.toLowerCase().trim());

export const exportCheckRequestSchema = z.object({
  email: emailSchema.optional(),
  userId: exportUserIdSchema.optional()
}).refine(data => data.email || data.userId, {
  message: 'Email or user id is required',
});

// Rate limiting configuration
export const RATE_LIMITS = {
  // Per IP address limits
  general: { windowMs: 15 * 60 * 1000, max: 100 }, // 100 requests per 15 minutes
  auth: { windowMs: 15 * 60 * 1000, max: 10 }, // 10 auth attempts per 15 minutes
  upload: { windowMs: 60 * 60 * 1000, max: 5 }, // 5 uploads per hour
  stats: { windowMs: 5 * 60 * 1000, max: 20 }, // 20 stats requests per 5 minutes
} as const;
