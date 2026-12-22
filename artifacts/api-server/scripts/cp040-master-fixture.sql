CREATE TABLE public.cp040_master_evidence(document_id int,identity_snapshot_match boolean,current_invoice_status text,current_date_present boolean,current_number_present boolean,current_pdf_present boolean,customer_ref_present boolean,master_found boolean,master_company_id int,master_company_registered boolean,master_company_active boolean,name_exact_match boolean,master_created_before_document boolean,master_not_updated_after_document boolean,read_only boolean);
-- synthetic IDs only
INSERT INTO public.cp040_master_evidence VALUES
 (102,true,'invoiced',false,false,false,true,true,null,false,false,true,true,true,true),
 (103,true,'invoiced',true,false,false,true,true,1,true,true,true,false,false,true),
 (104,true,'to_invoice',false,false,false,false,false,null,false,false,false,false,false,true);
