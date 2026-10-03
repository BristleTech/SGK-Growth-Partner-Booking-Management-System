-- Phase 1 — master schema (Schema & API Contract V1.2 §2, §4.1, §4.2, §4.3, §4.4)
-- Only GP cabins, fixed slots, non-bookable display periods and partner categories.
-- No booking, partner, guest, identity or platform tables yet (later phases).
-- There are no leader rooms in this system (founder decision C30).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS master;

-- §4.1 GP cabins. capacity_total includes the Growth Partner (C25, C28).
CREATE TABLE master.cabins (
  id                       uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  code                     varchar(20)  NOT NULL UNIQUE,
  name                     varchar(40)  NOT NULL UNIQUE,
  descriptor               varchar(120) NOT NULL,
  capacity_total           smallint     NOT NULL,
  has_presentation_screen  boolean      NOT NULL DEFAULT false,
  facilities               jsonb        NOT NULL DEFAULT '[]'::jsonb,
  display_order            smallint     NOT NULL UNIQUE,
  is_active                boolean      NOT NULL DEFAULT true,
  image_key                varchar(255),
  created_at               timestamptz  NOT NULL DEFAULT now(),
  updated_at               timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT cabins_capacity_min CHECK (capacity_total >= 2),
  CONSTRAINT cabins_code_format  CHECK (code ~ '^CAB-[A-Z]+$')
);

-- §4.2 Fixed one-hour slots (local business time, IST — C12).
CREATE TABLE master.slots (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  code           varchar(10) NOT NULL UNIQUE,
  start_time     time        NOT NULL UNIQUE,
  end_time       time        NOT NULL,
  display_order  smallint    NOT NULL UNIQUE,
  is_active      boolean     NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT slots_one_hour CHECK (end_time = start_time + interval '1 hour')
);

-- §4.3 Non-bookable periods — display only; they are not slots and can never be booked.
CREATE TABLE master.non_bookable_periods (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  label       varchar(20) NOT NULL,
  start_time  time        NOT NULL UNIQUE,
  end_time    time        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT non_bookable_label CHECK (label IN ('BUFFER', 'LUNCH')),
  CONSTRAINT non_bookable_order CHECK (end_time > start_time)
);

-- §4.4 The 29 Growth Partner categories (PRD §07).
CREATE TABLE master.categories (
  id                smallint    PRIMARY KEY,
  label             varchar(60) NOT NULL UNIQUE,
  requires_specify  boolean     NOT NULL DEFAULT false,
  display_order     smallint    NOT NULL UNIQUE,
  created_at        timestamptz NOT NULL DEFAULT now()
);
