import { normalizeStudentLanguage } from './translator.js'

const CATALOG_TEXT_ENTRIES = [
  ['titlePython', 'Python'],
  ['titleDigitalMarketingFull', 'Digital Marketing - From Basics to Practical Skills'],
  ['titleDigitalMarketingFoundations', 'Digital Marketing Foundations'],
  ['titlePromptEngineering', 'Prompt Engineering'],
  ['titleFullStack', 'Full Stack Development'],
  ['titleUiUx', 'UI/UX Design'],

  ['descPython', 'Learn Python programming from the basics and develop practical coding skills through hands-on learning'],
  ['descDigitalMarketing', 'Learn digital marketing fundamentals, social media marketing, SEO, content creation, email marketing and online advertising through practical lessons'],
  ['descPromptEngineering', 'Learn how to write effective AI prompts, communicate with generative AI tools, and create better outputs for real-world tasks'],
  ['descFullStack', 'Learn to build complete, responsive web applications by mastering frontend development, backend programming, databases, and API integration through practical projects'],
  ['descUiUx', 'Learn the fundamentals of UI/UX design, user research, wireframing, prototyping and creating intuitive digital experiences using industry-standard design tools'],

  ['objPython1', 'Understand Python fundamentals'],
  ['objPython2', 'Work with variables and data types'],
  ['objPython3', 'Use operators and expressions'],
  ['objPython4', 'Apply conditional statements'],
  ['objPython5', 'Understand for and while loops'],
  ['objPython6', 'Create and use functions'],
  ['objPython7', 'Work with lists, tuples and dictionaries'],
  ['objPython8', 'Develop basic Python programs'],

  ['objDm1', 'Understand the fundamentals of digital marketing'],
  ['objDm2', 'Identify different digital marketing channels'],
  ['objDm3', 'Understand search engine optimization (SEO)'],
  ['objDm4', 'Learn social media marketing strategies'],
  ['objDm5', 'Create engaging digital marketing content'],
  ['objDm6', 'Understand email marketing campaigns'],
  ['objDm7', 'Explore online advertising techniques'],
  ['objDm8', 'Understand website traffic and analytics'],
  ['objDm9', 'Develop basic digital marketing strategies'],
  ['objDm10', 'Measure digital marketing campaign performance'],
  ['objDmPlan', 'Plan digital marketing campaigns'],

  ['objPrompt1', 'Understand Prompt Engineering fundamentals'],
  ['objPrompt2', 'Learn how Generative AI interprets prompts'],
  ['objPrompt3', 'Write clear and effective prompts'],
  ['objPrompt4', 'Understand zero-shot and few-shot prompting'],
  ['objPrompt5', 'Apply role-based and context-based prompting'],
  ['objPrompt6', 'Explore advanced prompting techniques'],
  ['objPrompt7', 'Improve AI-generated responses through prompt refinement'],
  ['objPrompt8', 'Apply prompt engineering to real-world tasks'],

  ['objFullStack1', 'Understand frontend and backend web development'],
  ['objFullStack2', 'Build responsive web pages using HTML and CSS'],
  ['objFullStack3', 'Create interactive applications using JavaScript'],
  ['objFullStack4', 'Develop frontend applications using React'],
  ['objFullStack5', 'Build backend applications using Python and Django'],
  ['objFullStack6', 'Design and manage databases'],
  ['objFullStack7', 'Create and integrate REST APIs'],
  ['objFullStack8', 'Implement user authentication and authorization'],
  ['objFullStack9', 'Build and deploy complete full stack applications'],

  ['objUiUx1', 'Understand the difference between UI and UX design'],
  ['objUiUx2', 'Learn fundamental design principles and visual hierarchy'],
  ['objUiUx3', 'Understand user research and user personas'],
  ['objUiUx4', 'Create user journeys and user flows'],
  ['objUiUx5', 'Design low-fidelity and high-fidelity wireframes'],
  ['objUiUx6', 'Understand typography, colours and spacing'],
  ['objUiUx7', 'Create interactive prototypes using Figma'],
  ['objUiUx8', 'Apply usability and responsive design principles'],
  ['objUiUx9', 'Evaluate designs and identify usability improvements'],
  ['objUiUxDesignInterfaces', 'Design user interfaces'],

  ['skillPythonProgramming', 'Python Programming'],
  ['skillLogicalThinking', 'Logical Thinking'],
  ['skillProblemSolving', 'Problem Solving'],
  ['skillWritingPythonScripts', 'Writing Python Scripts'],
  ['skillWorkingWithDataStructures', 'Working with Data Structures'],
  ['skillDebuggingBasics', 'Debugging Basics'],
  ['skillDmFundamentals', 'Digital Marketing Fundamentals'],
  ['skillSocialMediaManagement', 'Social Media Management'],
  ['skillSeo', 'Search Engine Optimization'],
  ['skillContentCreation', 'Content Creation'],
  ['skillEmailCampaignManagement', 'Email Campaign Management'],
  ['skillOnlineAdvertising', 'Online Advertising'],
  ['skillAudienceTargeting', 'Audience Targeting'],
  ['skillMarketingAnalytics', 'Marketing Analytics'],
  ['skillCampaignPlanning', 'Campaign Planning'],
  ['skillPromptWriting', 'Prompt Writing'],
  ['skillAiCommunication', 'AI Communication'],
  ['skillCriticalThinking', 'Critical Thinking'],
  ['skillContentGeneration', 'Content Generation'],
  ['skillPromptOptimization', 'Prompt Optimization'],
  ['skillAiToolUsage', 'AI Tool Usage'],
  ['skillFrontendDevelopment', 'Frontend Development'],
  ['skillBackendDevelopment', 'Backend Development'],
  ['skillReactDevelopment', 'React Development'],
  ['skillDjangoDevelopment', 'Django Development'],
  ['skillDatabaseManagement', 'Database Management'],
  ['skillApiIntegration', 'API Integration'],
  ['skillResponsiveWebDesign', 'Responsive Web Design'],
  ['skillAuthentication', 'Authentication'],
  ['skillApplicationDeployment', 'Application Deployment'],
  ['skillUiDesign', 'UI Design'],
  ['skillUxResearch', 'UX Research'],
  ['skillWireframing', 'Wireframing'],
  ['skillPrototyping', 'Prototyping'],
  ['skillUserPersonaCreation', 'User Persona Creation'],
  ['skillUserJourneyMapping', 'User Journey Mapping'],
  ['skillVisualDesign', 'Visual Design'],
  ['skillFigma', 'Figma'],
  ['skillUsabilityTesting', 'Usability Testing'],
  ['skillResponsiveDesign', 'Responsive Design'],

  ['benPython1', 'Build simple Python applications'],
  ['benPython2', 'Automate basic repetitive tasks'],
  ['benPython3', 'Solve programming problems'],
  ['benPython4', 'Develop a foundation for Data Science and AI'],
  ['benPython5', 'Prepare for advanced programming concepts'],
  ['benDm1', 'Learn to promote products and services online'],
  ['benDm2', 'Understand how businesses attract customers digitally'],
  ['benDm3', 'Create basic social media marketing campaigns'],
  ['benDm4', 'Improve website visibility through SEO'],
  ['benDm5', 'Develop engaging marketing content'],
  ['benDm6', 'Understand and evaluate campaign performance'],
  ['benDm7', 'Build a foundation for digital marketing careers'],
  ['benPrompt1', 'Write better prompts for AI tools'],
  ['benPrompt2', 'Generate more accurate and useful AI responses'],
  ['benPrompt3', 'Improve productivity using Generative AI'],
  ['benPrompt4', 'Create content, summaries and ideas efficiently'],
  ['benPrompt5', 'Apply AI tools to academic and workplace tasks'],
  ['benPrompt6', 'Develop practical skills for AI-related careers'],
  ['benFullStack1', 'Build complete web applications from scratch'],
  ['benFullStack2', 'Create responsive websites for different devices'],
  ['benFullStack3', 'Develop and connect frontend and backend systems'],
  ['benFullStack4', 'Store and manage application data'],
  ['benFullStack5', 'Build real-world projects for a portfolio'],
  ['benFullStack6', 'Gain practical experience with modern development tools'],
  ['benFullStack7', 'Prepare for entry-level full stack developer roles'],
  ['benUiUx1', 'Ability to design professional website interfaces'],
  ['benUiUx2', 'Ability to create mobile application layouts'],
  ['benUiUx3', 'Experience creating interactive prototypes in Figma'],
  ['benUiUx4', 'Understanding of real-world user-centred design workflows'],
  ['benUiUx5', 'Ability to build a basic UI/UX portfolio project'],
  ['benUiUx6', 'Preparation for entry-level UI/UX design roles'],

  ['preBasicComputer', 'Basic computer knowledge'],
  ['preNoPriorProgramming', 'No prior programming experience required'],
  ['preComputerWithPython', 'A computer with Python installed'],
  ['preInternetBrowsing', 'Basic internet browsing skills'],
  ['preInterestMarketing', 'Interest in marketing and online business'],
  ['preNoPriorMarketing', 'No prior digital marketing experience required'],
  ['preInternetUnderstanding', 'Basic understanding of the internet'],
  ['preNoProgrammingRequired', 'No programming experience required'],
  ['preInternetBrowsers', 'Basic understanding of internet and web browsers'],
  ['preNoPriorFullStack', 'No prior full stack development experience required'],
  ['preInterestUiUx', 'Interest in website and mobile application design'],
  ['preNoPriorUiUx', 'No prior UI/UX design experience required'],
  ['preDigitalProductsHelpful', 'Basic understanding of digital products is helpful'],
]

const KNOWN_CATEGORY_KEYS = [
  'Digital Marketing',
  'Python',
  'Prompt Engineering',
  'UI/UX Design',
  'Full Stack Development',
  'Web Development',
  'Other',
]

export function normalizeCatalogLookupKey(text) {
  return String(text || '')
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[.。]+$/, '')
    .toLowerCase()
}

const CATALOG_KEY_BY_TEXT = new Map(
  CATALOG_TEXT_ENTRIES.map(([catalogKey, sourceText]) => [
    normalizeCatalogLookupKey(sourceText),
    catalogKey,
  ]),
)

const CATEGORY_KEY_BY_NORMALIZED = new Map(
  KNOWN_CATEGORY_KEYS.map((categoryKey) => [
    normalizeCatalogLookupKey(categoryKey),
    categoryKey,
  ]),
)

export function translateCatalogText(text, language, t) {
  if (typeof text !== 'string') return ''
  const normalizedLanguage = normalizeStudentLanguage(language)
  if (normalizedLanguage === 'en') return text

  const lookupKey = CATALOG_KEY_BY_TEXT.get(normalizeCatalogLookupKey(text))
  if (!lookupKey) return text
  return t(`resources.catalog.${lookupKey}`, undefined, text)
}

export function translateCategoryLabel(category, t) {
  if (typeof category !== 'string' || !category.trim()) return ''
  const matchedKey = CATEGORY_KEY_BY_NORMALIZED.get(normalizeCatalogLookupKey(category))
  if (!matchedKey) return category
  return t(`categories.items.${matchedKey}`, undefined, category)
}

export function translateDifficultyLabel(difficulty, t, fallbackKey = 'courses.difficulties.beginner') {
  if (typeof difficulty !== 'string' || !difficulty.trim()) {
    return fallbackKey ? t(fallbackKey) : ''
  }
  const normalized = difficulty
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
  return t(`courses.difficulties.${normalized}`, undefined, difficulty.replaceAll('-', ' '))
}

function translateCommaSeparatedSkills(skillsText, language, t) {
  return String(skillsText || '')
    .split(',')
    .map((item) => translateCatalogText(item.trim(), language, t))
    .filter(Boolean)
    .join(', ')
}

export function translateRecommendationWhy(course, language, t) {
  const normalizedLanguage = normalizeStudentLanguage(language)
  const rawWhy = typeof course?.why === 'string' ? course.why.trim() : ''

  if (normalizedLanguage === 'en') {
    return rawWhy || t('resources.whyUnavailable')
  }

  const localizedWhy = course?.translations?.[normalizedLanguage]?.why || course?.whyFr
  if (typeof localizedWhy === 'string' && localizedWhy.trim()) {
    return localizedWhy.trim()
  }

  if (!rawWhy) {
    return t('resources.whyUnavailable')
  }

  const sentences = rawWhy
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean)

  const translatedSentences = sentences.map((sentence) => {
    let match = sentence.match(/^Builds on skills from your previous learning:\s*(.+?)\.?$/i)
    if (match) {
      return t('resources.whyPatterns.buildsOnSkills', {
        skills: translateCommaSeparatedSkills(match[1], normalizedLanguage, t),
      })
    }

    match = sentence.match(/^Continues your previous learning in\s+(.+?)\.?$/i)
    if (match) {
      return t('resources.whyPatterns.continuesCategory', {
        category: translateCategoryLabel(match[1], t),
      })
    }

    if (/^Builds on topics and learning outcomes from your previous learning\.?$/i.test(sentence)) {
      return t('resources.whyPatterns.buildsOnTopics')
    }

    if (/^Recommended as an introductory course based on its listed difficulty\.?$/i.test(sentence)) {
      return t('resources.whyPatterns.introductoryCourse')
    }

    if (/^Recommended from the available course catalog\.?$/i.test(sentence)) {
      return t('resources.whyPatterns.catalogCourse')
    }

    match = sentence.match(/^Also covers skills not listed in your previous learning:\s*(.+?)\.?$/i)
    if (match) {
      return t('resources.whyPatterns.alsoCoversSkills', {
        skills: translateCommaSeparatedSkills(match[1], normalizedLanguage, t),
      })
    }

    match = sentence.match(/^Course-listed skills include:\s*(.+?)\.?$/i)
    if (match) {
      return t('resources.whyPatterns.listedSkillsInclude', {
        skills: translateCommaSeparatedSkills(match[1], normalizedLanguage, t),
      })
    }

    return translateCatalogText(sentence, normalizedLanguage, t)
  })

  return translatedSentences.join(' ')
}
