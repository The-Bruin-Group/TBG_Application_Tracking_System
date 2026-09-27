-- A GPA that was never reported.
--
-- `gpa` has been `not null` with a 0-4.30 check since the table was written,
-- and that constraint is load-bearing: it is the only validation the CSV import
-- path cannot route around, and it is why the Google Form webhook refuses a
-- submission it cannot read a GPA out of rather than inventing one.
--
-- What it cannot express is "the applicant has no GPA to report". That is not
-- hypothetical: the form asks "Overall College GPA", and an incoming freshman
-- answering "na" is answering correctly -- they are weeks into their first
-- quarter and have no college record. The submission is rejected, the applicant
-- sees a normal Google confirmation, and nothing reaches the ATS at all.
--
-- The alternative to null is a placeholder, and every placeholder is a lie a
-- reviewer cannot see: `gpa` is rendered as a bare number beside a candidate in
-- the name-blind compare screen, with nothing to say it was made up. A 3.50 or
-- a 4.00 standing in for "unknown" is indistinguishable from a reported one,
-- here and in March.
--
-- Widening is the cheap direction: dropping `not null` is catalog-only, needs
-- no table rewrite, and nothing that was valid before becomes invalid. Going
-- back is not -- re-adding it scans the table and fails outright if any null
-- exists -- so the write paths are deliberately left alone by this migration.
-- The webhook still rejects, the spreadsheet import still defaults, and the
-- applicant-facing form still requires a number. Nothing writes a null yet;
-- this only makes one representable, and makes every read path handle it.
--
-- The check constraint stays exactly as it is. A null is not compared by it --
-- `null >= 0` is null, not false, so the row passes -- which means a reported
-- GPA is still held to 0-4.30 and only an absent one is admitted.

alter table applications alter column gpa drop not null;

comment on column applications.gpa is
  'Reported GPA on a 0-4.30 scale, or null when the applicant reported none. '
  'Null is "not reported", never "zero" -- read paths must not coerce it, since '
  'Number(null) is 0 and 0 is a valid GPA.';
