-- Local test data: 20 sites (full data: `npm run dev -- import-legacy ../src/data/realSites.ts` in worker/)
insert into public.sites (slug, name, root_url, category) values
  ('ibm', 'ibm', 'https://ibm.com', 'Information Technology And Services'),
  ('tata-consultancy-services', 'tata consultancy services', 'https://tcs.com', 'Information Technology And Services'),
  ('accenture', 'accenture', 'https://accenture.com', 'Information Technology And Services'),
  ('ey', 'ey', 'https://ey.com', 'Accounting'),
  ('cognizant-technology-solutions', 'cognizant technology solutions', 'https://cognizant.com', 'Information Technology And Services'),
  ('microsoft', 'microsoft', 'https://microsoft.com', 'Computer Software'),
  ('at-t', 'at&t', 'https://att.com', 'Telecommunications'),
  ('united-states-air-force', 'united states air force', 'https://airforce.com', 'Defense & Space'),
  ('pwc', 'pwc', 'https://pwc.com', 'Accounting'),
  ('wells-fargo', 'wells fargo', 'https://wellsfargo.com', 'Financial Services'),
  ('infosys', 'infosys', 'https://infosys.com', 'Information Technology And Services'),
  ('deloitte', 'deloitte', 'https://deloitte.com', 'Management Consulting'),
  ('citi', 'citi', 'https://citigroup.com', 'Financial Services'),
  ('bank-of-america', 'bank of america', 'https://bankofamerica.com', 'Banking'),
  ('jpmorgan-chase-co', 'jpmorgan chase & co.', 'https://jpmorganchase.com', 'Financial Services'),
  ('us-navy', 'us navy', 'https://navy.com', 'Military'),
  ('amazon', 'amazon', 'https://amazon.com', 'Internet'),
  ('apple', 'apple', 'https://apple.com', 'Consumer Electronics'),
  ('siemens', 'siemens', 'https://siemens.com', 'Electrical/electronic Manufacturing'),
  ('oracle', 'oracle', 'https://oracle.com', 'Information Technology And Services')
on conflict (slug) do nothing;
