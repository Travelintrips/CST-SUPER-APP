CREATE TABLE public.cp037_payment_provenance(id int,document_id int,company_id int,document_company_id int,cfcp6c_doc boolean,cfcp6c_note boolean,raw_dev boolean,raw_cfcp6c boolean,typed_document_ref boolean,bank_reference_matches int,bank_reference_amount_matches int,bank_amount_only_matches int);
INSERT INTO public.payments VALUES (1,1,'sales',101,'paid',100),(2,1,'sales',102,'paid',100);
INSERT INTO public.cp037_payment_provenance VALUES(1,101,1,1,true,true,true,true,true,0,0,0),(2,102,1,1,true,true,true,false,true,1,0,1);
