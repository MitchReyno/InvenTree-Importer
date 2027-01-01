import { initializePartAttachmentFake } from './part-attachment-fake.ts'
import { FIRST_PKS } from './inventree-1.5.0-shared.ts'
import type { Pool } from 'pg'

/** The tables holding what a run creates, except its stock. */
export async function initializeEffectsFake(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS fake_part(pk bigint GENERATED ALWAYS AS IDENTITY(START WITH ${FIRST_PKS.part}) PRIMARY KEY,request_id bigint NOT NULL REFERENCES fake_request(id),body jsonb NOT NULL);
  CREATE TABLE IF NOT EXISTS fake_supported(pk bigint GENERATED ALWAYS AS IDENTITY(START WITH ${FIRST_PKS.supported}) PRIMARY KEY,family text NOT NULL,request_id bigint NOT NULL REFERENCES fake_request(id),body jsonb NOT NULL);
  CREATE TABLE IF NOT EXISTS fake_part_image(path text PRIMARY KEY,part text NOT NULL,bytes bytea NOT NULL);
  CREATE TABLE IF NOT EXISTS fake_record(pk bigint GENERATED ALWAYS AS IDENTITY(START WITH ${FIRST_PKS.record}) PRIMARY KEY,family text NOT NULL CHECK(family IN ('location','company')),request_id bigint NOT NULL REFERENCES fake_request(id),body jsonb NOT NULL,image_sha256 text);
  CREATE TABLE IF NOT EXISTS fake_deleted_part(pk text PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS fake_deleted_location(pk text PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS fake_part_default(part text PRIMARY KEY,location text NOT NULL);`)
  await initializePartAttachmentFake(pool)
}
